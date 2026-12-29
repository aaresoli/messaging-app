import http from "node:http";
import type net from "node:net";
import { io as ioc, type Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const C1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const mocks = vi.hoisted(() => ({ send: vi.fn(), read: vi.fn(), assertMember: vi.fn() }));

vi.mock("../src/db/prisma.js", () => ({
  pool: { query: vi.fn(async () => ({ rows: [] })) },
  prisma: {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        firstName: "A",
        lastName: "B",
        email: "a@example.com",
      })),
    },
  },
}));
vi.mock("../src/services/chat.service.js", () => ({
  getChatMemberIds: vi.fn(async () => [U1, U2]),
  assertChatMember: mocks.assertMember,
  markChatRead: mocks.read,
  sendMessageFast: mocks.send,
}));

import { createApp } from "../src/app.js";
import { createAccessToken, createRefreshToken } from "../src/auth/tokens.js";
import { attachSocketServer } from "../src/realtime/socket.js";
import { SOCKET_LIMITS, clearSocketLimits, exceededSocketLimit } from "../src/realtime/socketLimits.js";
import { createShutdown } from "../src/shutdown.js";
import { WIRE_EVENT, uuidToB64 } from "../src/realtime/socketWire.js";

let server: http.Server;
let io: ReturnType<typeof attachSocketServer>;
let base: string;
const clients: ClientSocket[] = [];
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const connect = (userId: string, options: { wire?: 1 | 2; sessionId?: string } = {}) =>
  new Promise<ClientSocket>((resolve, reject) => {
    const token = createAccessToken({ id: userId, email: "" }, options.sessionId);
    const socket = ioc(base, {
      transports: ["websocket"],
      forceNew: true,
      reconnection: false,
      extraHeaders: { cookie: `ma=${token}` },
      auth: { w: options.wire ?? 1 },
    });
    clients.push(socket);
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", reject);
  });

const ask = (socket: ClientSocket, event: string, payload: unknown) =>
  socket.timeout(2000).emitWithAck(event, payload);

const post = async (path: string, cookies: Record<string, string>) => {
  const { csrfToken } = (await (await fetch(`${base}/api/auth/csrf`)).json()) as { csrfToken: string };
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      "x-csrf-token": csrfToken,
      cookie: Object.entries({ mc: csrfToken, ...cookies })
        .map(([name, value]) => `${name}=${value}`)
        .join("; "),
    },
  });
};

beforeEach(async () => {
  clearSocketLimits();
  mocks.assertMember.mockResolvedValue({});
  mocks.read.mockResolvedValue("2026-01-01T00:00:00.000Z");
  mocks.send.mockReset();
  mocks.send.mockImplementation(async (senderId: string, chatId: string, input: { content: string }) => ({
    message: {
      id: C1,
      chatId,
      senderId,
      content: input.content,
      type: "TEXT",
      status: "SENT",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    memberIds: [U1, U2],
    created: false,
  }));
  server = http.createServer(createApp());
  io = attachSocketServer(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
});

afterEach(async () => {
  vi.useRealTimers();
  for (const client of clients.splice(0)) client.disconnect();
  server.closeAllConnections();
  if (server.listening) await io.close();
});

describe("socket rate limit", () => {
  it("covers all sockets of a user and refuses in the form the client knows", async () => {
    const [old, compact, other] = [await connect(U1), await connect(U1, { wire: 2 }), await connect(U2)];
    const sendOld = (s: ClientSocket) => ask(s, "message:new", { chatId: C1, content: "hi" });
    const sendCompact = () => ask(compact, WIRE_EVENT.MESSAGE_SEND, [uuidToB64(C1), "hi"]);

    const half = SOCKET_LIMITS.send.burst / 2;
    const answers = await Promise.all([
      ...Array.from({ length: half + 10 }, () => sendOld(old)),
      ...Array.from({ length: half + 10 }, sendCompact),
    ]);
    const accepted = answers.filter((a) => (Array.isArray(a) ? a[0] === 1 : a.ok)).length;
    // A token or two can come back while the test runs.
    expect(accepted).toBeGreaterThanOrEqual(SOCKET_LIMITS.send.burst);
    expect(accepted).toBeLessThanOrEqual(SOCKET_LIMITS.send.burst + 3);
    expect(mocks.send).toHaveBeenCalledTimes(accepted);
    expect(answers.find((a) => a.ok === false)).toEqual({
      ok: false,
      message: expect.stringContaining("too fast"),
    });
    expect(answers.find((a) => Array.isArray(a) && a[0] === 0)).toEqual([
      0,
      expect.stringContaining("too fast"),
    ]);
    expect(await sendOld(other)).toMatchObject({ ok: true });
  });

  it("limits joining and reading, and drops typing without an answer", async () => {
    const socket = await connect(U1, { wire: 2 });
    const peer = await connect(U2, { wire: 2 });
    const ref = uuidToB64(C1);
    await ask(peer, WIRE_EVENT.CHAT_JOIN, [ref]);
    const many = <T>(count: number, make: () => T) => Promise.all(Array.from({ length: count }, make));

    const joins = await many(SOCKET_LIMITS.join.burst + 10, () => ask(socket, WIRE_EVENT.CHAT_JOIN, [ref]));
    expect(joins[0][0]).toBe(1);
    expect(joins.at(-1)).toEqual([0, expect.stringContaining("too fast")]);

    const reads = await many(SOCKET_LIMITS.read.burst + 20, () => ask(socket, WIRE_EVENT.MESSAGE_READ, [ref]));
    expect(reads[0][0]).toBe(1);
    expect(reads.at(-1)).toEqual([0]);

    let typed = 0;
    const syncNeeded = vi.fn();
    peer.on(WIRE_EVENT.TYPING_START, () => typed++);
    socket.on(WIRE_EVENT.SYNC_NEEDED, syncNeeded);
    for (let i = 0; i < SOCKET_LIMITS.typing.burst + 40; i++) socket.emit(WIRE_EVENT.TYPING_START, [ref]);
    await wait(200);
    expect(typed).toBeGreaterThanOrEqual(SOCKET_LIMITS.typing.burst);
    expect(typed).toBeLessThan(SOCKET_LIMITS.typing.burst + 10);
    expect(syncNeeded).not.toHaveBeenCalled();
  });

  it("lets a user go on after a pause and leaves other events alone", () => {
    const { burst, perSecond } = SOCKET_LIMITS.send;
    for (let i = 0; i < burst; i++) expect(exceededSocketLimit(U1, "ms", 1000)).toBeNull();
    expect(exceededSocketLimit(U1, "ms", 1000)).toBe("send");
    for (let i = 0; i < perSecond; i++) expect(exceededSocketLimit(U1, "ms", 2000)).toBeNull();
    expect(exceededSocketLimit(U1, "ms", 2000)).toBe("send");
    expect(exceededSocketLimit(U1, "cl", 2000)).toBeNull();
  });
});

describe("socket lifetime", () => {
  const closed = (socket: ClientSocket) =>
    new Promise<string>((resolve) => socket.once("disconnect", (reason) => resolve(reason)));
  const connectExpiringIn = async (ms: number, sessionId?: string) => {
    // Sign in "15 minutes minus ms ago". Tokens count whole seconds.
    const now = Date.now();
    vi.useFakeTimers({ now: now - 15 * 60 * 1000 + ms, toFake: ["Date"] });
    const pending = connect(U1, { sessionId });
    vi.useRealTimers();
    return pending;
  };

  it("closes a socket when its sign-in expires", async () => {
    const socket = await connectExpiringIn(2000);
    const start = Date.now();
    expect(await closed(socket)).toBe("io server disconnect");
    expect(Date.now() - start).toBeLessThan(2500);
  });

  it("keeps a socket whose browser renewed its sign-in", async () => {
    const [renewed, forgotten] = [
      await connectExpiringIn(2500, "browser1"),
      await connectExpiringIn(2500, "browser2"),
    ];
    const res = await post("/api/auth/refresh", {
      mr: createRefreshToken({ id: U1, email: "" }, "browser1"),
    });
    expect(res.status).toBe(200);
    await closed(forgotten);
    await wait(300);
    expect(renewed.connected).toBe(true);
  });

  it("closes the sockets of the browser that logs out, and no others", async () => {
    const [tab1, tab2, phone] = [
      await connect(U1, { sessionId: "laptop" }),
      await connect(U1, { sessionId: "laptop" }),
      await connect(U1, { sessionId: "phone" }),
    ];
    const gone = Promise.all([closed(tab1), closed(tab2)]);
    // Only the refresh cookie is left when the access cookie has expired.
    const res = await post("/api/auth/logout", {
      mr: createRefreshToken({ id: U1, email: "" }, "laptop"),
    });
    expect(res.status).toBe(204);
    await gone;
    await wait(50);
    expect(phone.connected).toBe(true);
  });
});

describe("shutdown", () => {
  it("closes sockets and idle connections, then the database, then exits", async () => {
    const socket = await connect(U1);
    const dropped = new Promise((resolve) => socket.once("disconnect", resolve));
    await (await fetch(`${base}/api/auth/csrf`)).text(); // Leaves a kept-alive connection behind.
    const steps: string[] = [];
    const exit = vi.fn((code: number) => void steps.push(`exit ${code}`));
    const closeDatabase = vi.fn(async () => void steps.push("database"));
    const shutdown = createShutdown({ server, io, closeDatabase, exit, deadlineMs: 2000 });

    await Promise.all([shutdown("SIGTERM"), shutdown("SIGTERM")]);
    await dropped;
    expect(steps).toEqual(["database", "exit 0"]);
    expect(server.listening).toBe(false);
  });

  it("exits at the deadline when something hangs", async () => {
    const exit = vi.fn();
    const closeDatabase = () => new Promise<void>(() => undefined);
    void createShutdown({ server, io, closeDatabase, exit, deadlineMs: 100 })("SIGTERM");
    await wait(300);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });
});
