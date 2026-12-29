import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { io as connect, type Socket } from "socket.io-client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeWire3 } from "../../messaging-app-frontend/src/lib/httpWire3.js";

// Needs a migrated Postgres: TEST_DATABASE_URL=postgresql://... npm test
const databaseUrl = process.env.TEST_DATABASE_URL;

const cloudinary = vi.hoisted(() => ({ uploadBuffer: vi.fn(), destroyAsset: vi.fn() }));
vi.mock("../src/config/cloudinary.js", () => cloudinary);

type Json = Record<string, any>;

describe.skipIf(!databaseUrl)("message actions on a real database", () => {
  let server: Server;
  let base: string;
  let prisma: (typeof import("../src/db/prisma.js"))["prisma"];
  let cookieFor: (userId: string) => string;
  let csrf: string;
  const [ann, bob, eve] = [randomUUID(), randomUUID(), randomUUID()];
  let chat: string;
  let otherChat: string;
  const sockets: Socket[] = [];

  const api = async (userId: string, method: string, path: string, body?: object | FormData, wire3 = false) => {
    const form = body instanceof FormData;
    const res = await fetch(`${base}/api${path}`, {
      method,
      headers: {
        cookie: cookieFor(userId),
        "x-csrf-token": csrf,
        ...(wire3 ? { "x-wire": "3" } : {}),
        ...(form || !body ? {} : { "content-type": "application/json" }),
      },
      body: form ? body : body && JSON.stringify(body),
    });
    const packed = res.headers.get("content-type")?.includes("x-w3");
    const data = (
      packed ? decodeWire3(new Uint8Array(await res.arrayBuffer())) : await res.json()
    ) as Json;
    return { status: res.status, data };
  };
  const send = async (userId: string, body: object, chatId = chat) =>
    (await api(userId, "POST", `/chats/${chatId}/messages`, body)).data.message as Json;
  const at = (id: string, rest = "", chatId = chat) => `/chats/${chatId}/messages/${id}${rest}`;
  const newChat = async (...userIds: string[]) =>
    (await prisma.chat.create({ data: { members: { create: userIds.map((userId) => ({ userId })) } } })).id;

  const removeChats = async () => {
    // The database does not remove a chat's messages with it.
    await prisma.message.deleteMany({ where: { senderId: { in: [ann, bob, eve] } } });
    await prisma.chat.deleteMany({ where: { members: { some: { userId: { in: [ann, bob, eve] } } } } });
  };

  /** Everything Bob can read about the chat, from every endpoint and format. */
  const readAll = async () => {
    const out: Json[] = [];
    for (const wire3 of [false, true]) {
      const list = (await api(bob, "GET", "/chats", undefined, wire3)).data;
      const page = (await api(bob, "GET", `/chats/${chat}/messages`, undefined, wire3)).data;
      const boot = (await api(bob, "GET", "/auth/bootstrap", undefined, wire3)).data;
      const direct = (await api(bob, "POST", "/chats/direct", { otherUserId: ann })).data;
      out.push({
        messages: page.messages,
        bootMessages: boot.activeMessages.messages,
        previews: [
          list.chats.find((c: Json) => c.id === chat).lastMessage,
          boot.chats.find((c: Json) => c.id === chat).lastMessage,
          direct.chat.lastMessage,
        ],
      });
    }
    return out;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    ({ prisma } = await import("../src/db/prisma.js"));
    const { createApp } = await import("../src/app.js");
    const { attachSocketServer } = await import("../src/realtime/socket.js");
    const { ACCESS_COOKIE, createAccessToken } = await import("../src/auth/tokens.js");
    server = createServer(createApp());
    attachSocketServer(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    csrf = ((await (await fetch(`${base}/api/auth/csrf`)).json()) as Json).csrfToken;
    cookieFor = (id) => `${ACCESS_COOKIE}=${createAccessToken({ id, email: `${id}@test` })}; mc=${csrf}`;
    await prisma.user.createMany({
      data: [ann, bob, eve].map((id) => ({
        id,
        firstName: "T",
        lastName: "T",
        email: `${id}@test`,
        passwordHash: "x",
      })),
    });
  });

  beforeEach(async () => {
    vi.resetAllMocks();
    await removeChats();
    otherChat = await newChat(ann, eve);
    chat = await newChat(ann, bob);
  });

  afterAll(async () => {
    sockets.forEach((socket) => socket.disconnect());
    await removeChats();
    await prisma.user.deleteMany({ where: { id: { in: [ann, bob, eve] } } });
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
  });

  it("lets only the sender edit or delete, and only members react", async () => {
    const { id } = await send(ann, { content: "mine" });
    const like = { emoji: "👍", active: true };
    expect((await api(bob, "PATCH", at(id), { content: "x" })).status).toBe(403);
    expect((await api(bob, "DELETE", at(id))).status).toBe(403);
    expect((await api(eve, "PUT", at(id, "/reactions"), like)).status).toBe(403);
    // Eve is in the other chat, but the message is not.
    expect((await api(eve, "PUT", at(id, "/reactions", otherChat), like)).status).toBe(404);
    expect((await api(ann, "PATCH", at(id, "", otherChat), { content: "x" })).status).toBe(404);
    expect((await api(bob, "PUT", at(id, "/reactions"), { emoji: "💩", active: true })).status).toBe(400);
    expect((await api(ann, "PATCH", at(id), { content: "   " })).status).toBe(400);
    expect((await api(bob, "PUT", at(id, "/reactions"), like)).status).toBe(200);

    // The member cache still lists Bob here.
    await prisma.chatMember.deleteMany({ where: { chatId: chat, userId: bob } });
    expect((await api(bob, "PUT", at(id, "/reactions"), like)).status).toBe(403);
    expect(await prisma.message.findUnique({ where: { id } })).toMatchObject({ content: "mine" });
  });

  it("refuses a reply to a message of another chat", async () => {
    const secret = await send(ann, { content: "secret" }, otherChat);
    for (const replyToId of [secret.id, randomUUID()]) {
      const res = await api(bob, "POST", `/chats/${chat}/messages`, { content: "r", replyToId });
      expect(res).toMatchObject({ status: 400, data: { code: "REPLY_NOT_FOUND" } });
    }
    expect(await prisma.message.count({ where: { chatId: chat } })).toBe(0);
  });

  it("keeps one row for a reaction added many times at once", async () => {
    const { id } = await send(ann, { content: "hi" });
    const react = (user: string, active: boolean) =>
      api(user, "PUT", at(id, "/reactions"), { emoji: "👍", active });
    await Promise.all([...Array(5)].flatMap(() => [react(ann, true), react(bob, true)]));
    const [{ messages }] = await readAll();
    expect(messages[0].ext.revision).toBe(2);
    expect(messages[0].ext.reactions).toHaveLength(1);
    expect(messages[0].ext.reactions[0].userIds.sort()).toEqual([ann, bob].sort());
    await react(ann, false);
    expect((await react(bob, false)).data.message.ext).toEqual({ revision: 4 });
  });

  describe.each(["SQL", "Prisma"])("on the %s path", (path) => {
    let pool: unknown;
    beforeAll(() => {
      pool = (prisma as unknown as Json).$pool;
      if (path === "Prisma") {
        Object.defineProperty(prisma, "$pool", { value: undefined, configurable: true });
      }
    });
    afterAll(() => {
      Object.defineProperty(prisma, "$pool", { value: pool, configurable: true });
    });

    it("returns replies, edits and reactions from every endpoint", async () => {
      const original = await send(ann, { content: "o".repeat(300) });
      const reply = await send(bob, { content: "reply", replyToId: original.id });
      const quote = { id: original.id, senderId: ann, type: "TEXT", content: "o".repeat(200) };
      expect(reply.ext).toEqual({ replyTo: quote });
      await api(bob, "PATCH", at(reply.id), { content: "reply 2" });
      await api(ann, "PUT", at(reply.id, "/reactions"), { emoji: "❤️", active: true });

      const ext = {
        revision: 2,
        edited: true,
        replyTo: quote,
        reactions: [{ emoji: "❤️", userIds: [ann] }],
      };
      for (const { messages, bootMessages, previews } of await readAll()) {
        for (const copy of [messages[1], bootMessages[1], ...previews]) {
          expect(copy).toMatchObject({ id: reply.id, content: "reply 2" });
          expect(copy.ext).toEqual(ext);
        }
        expect(messages[0]).not.toHaveProperty("ext");
      }
      // Older pages have their own queries.
      const cursor = `${Date.now() + 1000}_${randomUUID()}`;
      if (path === "SQL") {
        const older = await api(bob, "GET", `/chats/${chat}/messages?cursor=${cursor}`);
        expect(older.data.messages[1].ext).toEqual(ext);
      }
    });

    it("returns nothing of a deleted text or image, anywhere", async () => {
      cloudinary.uploadBuffer.mockResolvedValue({
        url: "https://cdn.test/SECRET.png",
        publicId: "image_messages/1",
        mimeType: "image/png",
        size: 9,
      });
      const form = new FormData();
      form.set("type", "IMAGE");
      form.set("image", new Blob([Buffer.from("89504e470d0a1a0a", "hex")], { type: "image/png" }), "a.png");
      const image = (await api(ann, "POST", `/chats/${chat}/messages`, form)).data.message;
      const text = await send(ann, { content: "SECRET text" });
      const ids = [image.id, text.id];
      for (const replyToId of ids) {
        const reply = await send(bob, { content: "re", replyToId });
        if (replyToId === image.id) expect(JSON.stringify(reply)).not.toContain("SECRET");
      }
      await api(bob, "PUT", at(text.id, "/reactions"), { emoji: "😂", active: true });

      for (const id of ids) {
        const res = await api(ann, "DELETE", at(id));
        expect(res).toMatchObject({ status: 200, data: { message: { content: "", ext: { deleted: true } } } });
      }
      const before = await readAll();
      expect(JSON.stringify(before)).not.toContain("SECRET");
      expect(before[0].messages.map((m: Json) => m.ext?.deleted ?? m.ext?.replyTo.deleted)).toEqual([
        true, true, true, true,
      ]);
      expect(cloudinary.destroyAsset.mock.calls).toEqual([["image_messages/1"]]);

      // The newest message of the chat shows as deleted in the list.
      const newest = await send(ann, { content: "SECRET newest" });
      await api(ann, "DELETE", at(newest.id));
      for (const { previews } of await readAll()) {
        for (const preview of previews) {
          expect(preview).toMatchObject({ id: newest.id, content: "", ext: { deleted: true } });
        }
      }

      const like = { emoji: "👍", active: true };
      expect((await api(bob, "PUT", at(text.id, "/reactions"), like)).status).toBe(409);
      expect((await api(ann, "PATCH", at(text.id), { content: "back" })).status).toBe(409);
      expect((await api(ann, "DELETE", at(text.id))).status).toBe(200);
      expect(await prisma.messageReaction.count({ where: { messageId: text.id } })).toBe(0);
    });

    it("stores a repeated send once, also after an edit or a deletion", async () => {
      const body = { content: "first", clientMessageId: randomUUID() };
      const { id } = await send(ann, body);
      expect((await api(ann, "POST", `/chats/${chat}/messages`, { ...body, content: "no" })).status).toBe(409);
      await api(ann, "PATCH", at(id), { content: "second" });
      expect(await send(ann, body)).toMatchObject({ id, content: "second", ext: { edited: true } });
      await api(ann, "DELETE", at(id));
      expect(await send(ann, body)).toMatchObject({ id, content: "", ext: { deleted: true } });
      expect((await api(ann, "POST", `/chats/${otherChat}/messages`, body)).status).toBe(409);
      expect(await prisma.message.count({ where: { chatId: chat } })).toBe(1);
    });
  });

  it("tries again to remove an image that could not be removed", async () => {
    const { id } = await prisma.message.create({
      data: { chatId: chat, senderId: ann, type: "IMAGE", content: "u", mediaUrl: "u", mediaPublicId: "p" },
    });
    cloudinary.destroyAsset.mockRejectedValueOnce(new Error("offline"));
    expect((await api(ann, "DELETE", at(id))).status).toBe(200);
    expect((await prisma.message.findUnique({ where: { id } }))?.mediaPublicId).toBe("p");
    await api(ann, "DELETE", at(id));
    expect(await prisma.message.findUnique({ where: { id } })).toMatchObject({ mediaPublicId: null, content: "" });
  });

  it("tells members, and only them, and corrects a device that repeats a deleted send", async () => {
    const open = async (userId: string) => {
      const socket = connect(base, {
        transports: ["websocket"],
        extraHeaders: { cookie: cookieFor(userId) },
        forceNew: true,
      });
      sockets.push(socket);
      const events: Json[] = [];
      socket.on("ev", (event) => events.push(event));
      await new Promise<void>((resolve) => socket.on("connect", () => resolve()));
      return { socket, events };
    };
    const [a, b, e] = await Promise.all([open(ann), open(bob), open(eve)]);
    const original = await send(ann, { content: "hi" });
    const reply = await send(bob, { content: "yo", replyToId: original.id });
    await api(ann, "PUT", at(reply.id, "/reactions"), { emoji: "🙏", active: true });
    await vi.waitFor(() => expect(b.events).toHaveLength(2));
    expect(a.events).toEqual(b.events);
    expect(b.events[0]).toMatchObject({
      type: "message:changed",
      chatId: chat,
      data: { id: reply.id, content: "yo", ext: { replyTo: { id: original.id } } },
    });

    const payload = { chatId: chat, content: "gone", clientMessageId: randomUUID() };
    const first = await a.socket.emitWithAck("message:new", payload);
    await api(ann, "DELETE", at(first.id));
    await vi.waitFor(() => expect(b.events).toHaveLength(3));
    a.events.length = 0;
    expect(await a.socket.emitWithAck("message:new", payload)).toMatchObject({ ok: true, id: first.id });
    await vi.waitFor(() => expect(a.events).toHaveLength(1));
    expect(a.events[0].data).toMatchObject({ id: first.id, content: "", ext: { deleted: true } });
    expect(b.events).toHaveLength(3);
    expect(e.events).toEqual([]);
  });
});
