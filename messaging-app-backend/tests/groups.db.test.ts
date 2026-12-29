import http from "node:http";
import type net from "node:net";
import { readFileSync } from "node:fs";
import { io as ioc, type Socket as ClientSocket } from "socket.io-client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeWire3 } from "../../messaging-app-frontend/src/lib/httpWire3.js";

/**
 * Needs a database that has the migrations: TEST_DATABASE_URL=postgresql://… npm test
 * Everything it creates belongs to its own users and is deleted at the end.
 */
const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("groups and chat settings, on a real database", () => {
  type Event = { type: string; chatId: string; data: any };
  type Device = { socket: ClientSocket; events: Event[]; heard: string[] };

  let db: typeof import("../src/db/prisma.js");
  let cache: typeof import("../src/services/cache.js");
  let chats: typeof import("../src/services/chat.service.js");
  let createAccessToken: typeof import("../src/auth/tokens.js").createAccessToken;
  let server: http.Server;
  let base = "";
  let csrf = "";
  let people: string[] = [];
  const devices: Device[] = [];

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", databaseUrl!);
    db = await import("../src/db/prisma.js");
    cache = await import("../src/services/cache.js");
    chats = await import("../src/services/chat.service.js");
    ({ createAccessToken } = await import("../src/auth/tokens.js"));
    const { createApp } = await import("../src/app.js");
    const { attachSocketServer } = await import("../src/realtime/socket.js");
    server = http.createServer(createApp());
    attachSocketServer(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
    csrf = ((await (await fetch(`${base}/api/auth/csrf`)).json()) as { csrfToken: string }).csrfToken;
  });

  beforeEach(async () => {
    const created = await db.prisma.user.createManyAndReturn({
      data: Array.from({ length: 6 }, (_, i) => ({
        firstName: `P${i}`,
        lastName: "Test",
        email: `${crypto.randomUUID()}@groups.test`,
        passwordHash: "x",
      })),
    });
    people = created.map((user) => user.id);
  });

  afterEach(async () => {
    for (const { socket } of devices.splice(0)) socket.disconnect();
    await db.prisma.chat.deleteMany({ where: { members: { some: { userId: { in: people } } } } });
    await db.prisma.user.deleteMany({ where: { id: { in: people } } });
  });

  afterAll(async () => {
    server?.close();
    await db?.prisma.$disconnect();
    await db?.pool.end().catch(() => undefined);
    vi.unstubAllEnvs();
  });

  const cookie = (id: string) => `ma=${createAccessToken({ id, email: "x@groups.test" })}; mc=${csrf}`;

  const call = async (as: string, method: string, path: string, body?: unknown, wire?: string) => {
    const res = await fetch(`${base}/api${path}`, {
      method,
      headers: {
        cookie: cookie(as),
        "x-csrf-token": csrf,
        ...(wire ? { "x-wire": wire } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (wire) {
      return { status: res.status, body: decodeWire3<any>(new Uint8Array(await res.arrayBuffer())) };
    }
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };

  const makeGroup = async (...ids: string[]) => {
    const { body } = await call(ids[0], "POST", "/chats/group", { name: "Team", memberIds: ids.slice(1) });
    return body.chat.id as string;
  };

  const roles = async (chatId: string) => {
    const rows = await db.prisma.chatMember.findMany({
      where: { chatId },
      orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
    });
    return Object.fromEntries(rows.map((row) => [row.userId, row.role]));
  };
  const owners = async (chatId: string) =>
    Object.entries(await roles(chatId)).flatMap(([id, role]) => (role === "OWNER" ? [id] : []));

  const connect = async (id: string): Promise<Device> => {
    const socket = ioc(base, {
      transports: ["websocket"],
      forceNew: true,
      reconnection: false,
      extraHeaders: { cookie: cookie(id) },
    });
    const device: Device = { socket, events: [], heard: [] };
    devices.push(device);
    socket.on("ev", (event: Event) => device.events.push(event));
    for (const name of ["message:new", "chat:updated", "message:read", "typing:start", "typing:stop"]) {
      socket.on(name, () => device.heard.push(name));
    }
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("connect_error", reject);
    });
    return device;
  };
  const ask = (device: Device, event: string, payload: unknown) =>
    device.socket.timeout(2_000).emitWithAck(event, payload) as Promise<{ ok: boolean }>;

  it("lets only the owner rename, add, remove and hand over", async () => {
    const [owner, member, other, outsider] = people;
    const chatId = await makeGroup(owner, member, other);

    for (const [as, code] of [
      [member, "NOT_CHAT_OWNER"],
      [outsider, "NOT_CHAT_MEMBER"],
    ] as const) {
      for (const [method, path, body] of [
        ["PATCH", "", { name: "Mine" }],
        ["POST", "/members", { memberIds: [people[4]] }],
        ["DELETE", `/members/${other}`, undefined],
        ["POST", "/owner", { userId: as }],
      ] as const) {
        const res = await call(as, method, `/chats/${chatId}${path}`, body);
        expect([res.status, res.body.code]).toEqual([403, code]);
      }
    }
    expect((await call(outsider, "GET", `/chats/${chatId}/members`)).status).toBe(403);
    expect((await call(outsider, "POST", `/chats/${chatId}/leave`)).status).toBe(403);
    expect((await call(outsider, "PATCH", `/chats/${chatId}/settings`, { muted: true })).status).toBe(403);

    expect((await call(owner, "PATCH", `/chats/${chatId}`, { name: "  New  " })).status).toBe(204);
    expect((await call(owner, "POST", `/chats/${chatId}/members`, { memberIds: [outsider, member] })).status).toBe(204);
    expect((await call(owner, "DELETE", `/chats/${chatId}/members/${other}`)).status).toBe(204);
    expect((await call(owner, "DELETE", `/chats/${chatId}/members/${other}`)).body.code).toBe("MEMBER_NOT_FOUND");
    expect((await call(owner, "DELETE", `/chats/${chatId}/members/${owner}`)).body.code).toBe("CANNOT_REMOVE_SELF");
    expect((await call(owner, "POST", `/chats/${chatId}/owner`, { userId: other })).body.code).toBe("MEMBER_NOT_FOUND");
    expect((await call(owner, "POST", `/chats/${chatId}/owner`, { userId: member })).status).toBe(204);

    const seen = await call(outsider, "GET", `/chats/${chatId}/members`);
    expect(seen.body.name).toBe("New");
    expect(Object.fromEntries(seen.body.members.map((m: any) => [m.userId, m.role]))).toEqual({
      [owner]: "MEMBER",
      [member]: "OWNER",
      [outsider]: "MEMBER",
    });
  });

  it("limits a group to 50 people", async () => {
    const [owner, member] = people;
    const chatId = await makeGroup(owner, member);
    const extra = await db.prisma.user.createManyAndReturn({
      data: Array.from({ length: 49 }, () => ({
        firstName: "E",
        lastName: "E",
        email: `${crypto.randomUUID()}@groups.test`,
        passwordHash: "x",
      })),
    });
    people.push(...extra.map((user) => user.id));
    const res = await call(owner, "POST", `/chats/${chatId}/members`, { memberIds: extra.map((u) => u.id) });
    expect(res.body.code).toBe("GROUP_TOO_LARGE");
    expect(Object.keys(await roles(chatId))).toHaveLength(2);
  });

  it("refuses every group action on a direct chat", async () => {
    const [a, b, c] = people;
    const chatId = (await call(a, "POST", "/chats/direct", { otherUserId: b })).body.chat.id;
    for (const [method, path, body] of [
      ["GET", "/members", undefined],
      ["PATCH", "", { name: "X" }],
      ["POST", "/members", { memberIds: [c] }],
      ["DELETE", `/members/${b}`, undefined],
      ["POST", "/owner", { userId: b }],
      ["POST", "/leave", undefined],
    ] as const) {
      const res = await call(a, method, `/chats/${chatId}${path}`, body);
      expect([res.status, res.body.code]).toEqual([400, "NOT_A_GROUP"]);
    }
  });

  it("passes ownership to the longest-standing member, and deletes the group after the last one", async () => {
    const [owner, late, early] = people;
    const chatId = await makeGroup(owner, late, early);
    await db.prisma.chatMember.update({
      where: { chatId_userId: { chatId, userId: early } },
      data: { joinedAt: new Date("2020-01-01") },
    });
    await call(owner, "POST", `/chats/${chatId}/messages`, { content: "kept until the end" });
    expect(await db.prisma.message.count({ where: { chatId } })).toBe(1);

    await call(owner, "POST", `/chats/${chatId}/leave`);
    expect(await roles(chatId)).toEqual({ [early]: "OWNER", [late]: "MEMBER" });
    await call(late, "POST", `/chats/${chatId}/leave`);
    expect(await owners(chatId)).toEqual([early]);
    expect((await call(early, "POST", `/chats/${chatId}/leave`)).status).toBe(204);
    expect(await db.prisma.chat.findUnique({ where: { id: chatId } })).toBeNull();
    expect(await db.prisma.message.count({ where: { chatId } })).toBe(0);
  });

  it("has the delete rules the schema promises", async () => {
    const { rows } = await db.pool.query<{ name: string; rule: string }>(
      `SELECT conname AS name, confdeltype AS rule FROM pg_constraint
       WHERE conname IN ('Message_chatId_fkey', 'Message_senderId_fkey', 'ChatMember_chatId_fkey', 'ChatMember_userId_fkey')`,
    );
    expect(rows).toHaveLength(4);
    expect(rows.filter((row) => row.rule !== "c")).toEqual([]);
  });

  it("keeps exactly one owner through changes made at the same moment", async () => {
    const [a, b, c, d, e] = people;
    for (let round = 0; round < 15; round++) {
      const chatId = await makeGroup(a, b, c, d, e);
      const results = await Promise.all([
        call(a, "POST", `/chats/${chatId}/owner`, { userId: b }),
        call(a, "POST", `/chats/${chatId}/owner`, { userId: c }),
        call(a, "DELETE", `/chats/${chatId}/members/${b}`),
        call(a, "POST", `/chats/${chatId}/leave`),
        call(b, "POST", `/chats/${chatId}/leave`),
        call(d, "POST", `/chats/${chatId}/messages`, { content: `m${round}` }),
        call(c, "POST", `/chats/${chatId}/read`),
      ]);
      expect(results.filter((res) => res.status >= 500)).toEqual([]);
      expect(await owners(chatId)).toHaveLength(1);
    }
  });

  it("deletes the group when everyone leaves at the same moment", async () => {
    const [a, b, c, d] = people;
    const chatId = await makeGroup(a, b, c, d);
    const results = await Promise.all([a, b, c, d].map((id) => call(id, "POST", `/chats/${chatId}/leave`)));
    expect(results.map((res) => res.status)).toEqual([204, 204, 204, 204]);
    expect(await db.prisma.chat.findUnique({ where: { id: chatId } })).toBeNull();
  });

  it("cuts a removed member off at once, over HTTP and on an open socket", async () => {
    const [owner, removed, witness] = people;
    const chatId = await makeGroup(owner, removed, witness);
    const [ownerDevice, first, second, witnessDevice] = await Promise.all(
      [owner, removed, removed, witness].map(connect),
    );
    // The second device of the removed person has the app open, but not this chat.
    for (const device of [ownerDevice, first, witnessDevice]) {
      expect(await ask(device, "chat:join", { chatId })).toMatchObject({ ok: true });
    }
    expect((await call(removed, "GET", `/chats/${chatId}/messages`)).status).toBe(200);
    await ask(ownerDevice, "message:new", { chatId, content: "before" });
    await vi.waitFor(() => expect([first.heard, second.heard]).toEqual([["message:new"], ["chat:updated"]]));

    expect((await call(owner, "DELETE", `/chats/${chatId}/members/${removed}`)).status).toBe(204);
    first.heard.length = second.heard.length = witnessDevice.heard.length = 0;

    expect((await call(removed, "GET", `/chats/${chatId}/messages`)).status).toBe(403);
    expect((await call(removed, "GET", `/chats/${chatId}/members`)).status).toBe(403);
    expect((await call(removed, "POST", `/chats/${chatId}/messages`, { content: "x" })).status).toBe(403);
    expect((await call(removed, "POST", `/chats/${chatId}/read`)).status).toBe(403);
    expect((await call(removed, "GET", "/chats")).body.chats).toEqual([]);
    expect(await ask(first, "message:new", { chatId, content: "x" })).toMatchObject({ ok: false });
    expect(await ask(first, "message:read", { chatId })).toMatchObject({ ok: false });
    expect(await ask(first, "chat:join", { chatId })).toMatchObject({ ok: false });
    const refused = new Promise((resolve) => first.socket.once("sync:needed", resolve));
    first.socket.emit("typing:start", { chatId });
    await refused;

    ownerDevice.socket.emit("typing:start", { chatId });
    ownerDevice.socket.emit("typing:stop", { chatId });
    await ask(ownerDevice, "message:read", { chatId });
    await ask(ownerDevice, "message:new", { chatId, content: "after" });
    await vi.waitFor(() =>
      expect(witnessDevice.heard.sort()).toEqual(["message:new", "message:read", "typing:start", "typing:stop"]),
    );
    expect([first.heard, second.heard]).toEqual([[], []]);
    for (const device of [first, second]) {
      expect(device.events.map((event) => event.type)).toEqual(["chat:removed"]);
    }
    expect(witnessDevice.events).toHaveLength(1);
    expect(witnessDevice.events[0].data.members.map((m: any) => m.userId).sort()).toEqual([owner, witness].sort());
    expect(await db.prisma.message.count({ where: { chatId, senderId: removed } })).toBe(0);
  });

  it("does not let a slow read of the members bring a removed one back", async () => {
    const [owner, removed] = people;
    const chatId = await makeGroup(owner, removed);
    cache.invalidateChatMembers(chatId);

    const query = db.pool.query.bind(db.pool) as (...args: unknown[]) => Promise<unknown>;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const spy = vi.spyOn(db.pool, "query").mockImplementationOnce((async (...args: unknown[]) => {
      const result = await query(...args);
      await held;
      return result;
    }) as never);
    const slow = chats.assertChatMember(chatId, removed);
    await call(owner, "DELETE", `/chats/${chatId}/members/${removed}`);
    release();
    await expect(slow).rejects.toMatchObject({ code: "NOT_CHAT_MEMBER" });
    spy.mockRestore();
    expect((await call(removed, "GET", `/chats/${chatId}/messages`)).status).toBe(403);
  });

  it("refuses a message that was waiting while its sender was removed", async () => {
    const [owner, removed] = people;
    const chatId = await makeGroup(owner, removed);
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT 1 FROM "Chat" WHERE id = $1 FOR UPDATE`, [chatId]);
      const sending = call(removed, "POST", `/chats/${chatId}/messages`, { content: "too late" });
      await vi.waitFor(async () => {
        const { rows } = await db.pool.query(
          `SELECT 1 FROM pg_stat_activity
           WHERE wait_event_type = 'Lock' AND datname = current_database() AND query LIKE '%FOR NO KEY UPDATE%'`,
        );
        expect(rows).toHaveLength(1);
      });
      await client.query(`DELETE FROM "ChatMember" WHERE "chatId" = $1 AND "userId" = $2`, [chatId, removed]);
      await client.query("COMMIT");
      expect((await sending).status).toBe(403);
      expect(await db.prisma.message.count({ where: { chatId } })).toBe(0);
    } finally {
      client.release();
    }
  });

  it("tells an added member, who can then read and take part", async () => {
    const [owner, member, added] = people;
    const chatId = await makeGroup(owner, member);
    const [memberDevice, addedDevice] = await Promise.all([member, added].map(connect));
    expect(await ask(addedDevice, "chat:join", { chatId })).toMatchObject({ ok: false });

    await call(owner, "POST", `/chats/${chatId}/members`, { memberIds: [added] });
    await vi.waitFor(() => expect(addedDevice.events).toEqual([{ type: "chat:added", chatId, data: null }]));
    await vi.waitFor(() => expect(memberDevice.events[0]?.data.users[added].firstName).toBe("P2"));
    expect(await ask(addedDevice, "chat:join", { chatId })).toMatchObject({ ok: true });
    expect(await ask(addedDevice, "message:new", { chatId, content: "hi" })).toMatchObject({ ok: true });
  });

  it("still names someone who left, on the messages they wrote", async () => {
    const [owner, gone] = people;
    const chatId = await makeGroup(owner, gone);
    await call(gone, "POST", `/chats/${chatId}/messages`, { content: "bye" });
    await call(gone, "POST", `/chats/${chatId}/leave`);
    const boot = (await call(owner, "GET", "/auth/bootstrap", undefined, "3")).body;
    expect(boot.activeMessages.senders[gone]).toMatchObject({ firstName: "P1" });
  });

  it("keeps pin, mute and archive per person, on every way of loading chats", async () => {
    const [me, other, third] = people;
    const pinned = await makeGroup(me, other);
    const archived = await makeGroup(me, other);
    const plain = (await call(me, "POST", "/chats/direct", { otherUserId: third })).body.chat.id;
    const [phone, stranger] = await Promise.all([me, other].map(connect));
    await call(me, "PATCH", `/chats/${pinned}/settings`, { pinned: true, muted: true });
    await call(me, "PATCH", `/chats/${archived}/settings`, { archived: true });
    await vi.waitFor(() =>
      expect(phone.events.map((event) => event.data)).toEqual([{ pinned: true, muted: true }, { archived: true }]),
    );
    expect(stranger.events).toEqual([]);

    const expected = [
      [pinned, { pinned: true, muted: true }],
      [plain, undefined],
      [archived, { archived: true }],
    ];
    const summary = (list: any[]) => list.map((chat) => [chat.id, chat.ext]);
    expect(summary((await call(me, "GET", "/chats")).body.chats)).toEqual(expected);
    expect(summary((await call(me, "GET", "/chats", undefined, "3")).body.chats)).toEqual(expected);
    const boot = (await call(me, "GET", "/auth/bootstrap", undefined, "3")).body;
    expect(summary(boot.chats)).toEqual(expected);
    expect(boot.activeChatId).toBe(pinned);

    // The way without a direct connection to Postgres.
    const pool = Object.getOwnPropertyDescriptor(db.prisma, "$pool")!;
    Object.defineProperty(db.prisma, "$pool", { ...pool, value: undefined });
    expect(summary((await chats.listChats(me)).chats)).toEqual(expected);
    Object.defineProperty(db.prisma, "$pool", pool);

    expect((await call(other, "GET", "/chats")).body.chats.every((chat: any) => !chat.ext)).toBe(true);

    expect((await call(me, "PATCH", `/chats/${plain}/settings`, {})).status).toBe(400);
    expect((await call(me, "PATCH", `/chats/${plain}/settings`, { pinned: true, archived: true })).status).toBe(400);
    await call(me, "PATCH", `/chats/${pinned}/settings`, { archived: true });
    const after = (await call(me, "GET", "/chats")).body.chats.find((chat: any) => chat.id === pinned);
    expect(after.ext).toEqual({ muted: true, archived: true });
  });

  it("brings an archived chat back on someone else's message, unless it is muted", async () => {
    const [me, other] = people;
    const quiet = await makeGroup(me, other);
    const normal = await makeGroup(me, other);
    await call(me, "PATCH", `/chats/${quiet}/settings`, { archived: true, muted: true });
    await call(me, "PATCH", `/chats/${normal}/settings`, { archived: true });
    const ext = async (id: string) =>
      (await call(me, "GET", "/chats")).body.chats.find((chat: any) => chat.id === id).ext;

    await call(me, "POST", `/chats/${normal}/messages`, { content: "mine" });
    expect(await ext(normal)).toEqual({ archived: true });
    for (const id of [quiet, normal]) await call(other, "POST", `/chats/${id}/messages`, { content: "hi" });
    expect(await ext(normal)).toBeUndefined();
    expect(await ext(quiet)).toEqual({ archived: true, muted: true });
  });

  it("gives every existing group exactly one owner when the migration runs", async () => {
    const [a, b, c] = people;
    const none = await makeGroup(a, b, c);
    const several = await makeGroup(a, b, c);
    const direct = (await call(a, "POST", "/chats/direct", { otherUserId: b })).body.chat.id;
    await db.prisma.chatMember.updateMany({ where: { chatId: none }, data: { role: "MEMBER" } });
    await db.prisma.chatMember.updateMany({ where: { chatId: several }, data: { role: "OWNER" } });
    const sql = readFileSync(
      new URL("../prisma/migrations/20261229120000_group_management/migration.sql", import.meta.url),
      "utf8",
    );
    await db.pool.query(sql.slice(sql.indexOf('UPDATE "ChatMember"'), sql.indexOf("-- The first migration")));
    expect(await owners(none)).toHaveLength(1);
    expect(await owners(several)).toHaveLength(1);
    expect(await owners(direct)).toEqual([a]);
  });
});
