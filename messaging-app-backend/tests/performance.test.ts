import { EventEmitter } from "node:events";
import http from "node:http";
import crypto from "node:crypto";
import zlib from "node:zlib";
import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  REFRESH_COOKIE_PATH,
  clearAuthCookies,
  createAccessToken,
  createRefreshToken,
  setAuthCookies,
  verifyAccessToken,
  verifyRefreshToken,
} from "../src/auth/tokens.js";
import { compressJsonMiddleware } from "../src/middleware/compress.js";
import { messagesQuerySchema } from "../src/schemas.js";
import {
  chatMembersCache,
  invalidateChatMembers,
  setCachedChatMembers,
} from "../src/services/cache.js";
import { formatChat, formatListUser, formatMessage } from "../src/services/formatters.js";
import {
  b64ToUuid,
  encodeWireBootstrap,
  encodeWireChats,
  encodeWireMessages,
  encodeWireUsers,
  uuidToB64,
} from "../src/wire/httpWire.js";
import { decodeWirePayload } from "../../messaging-app-frontend/src/lib/httpWire.js";

function runCompressMiddleware(headers: Record<string, string>, payload: unknown, method = "GET") {
  const req = { method, headers } as unknown as Request;
  const resHeaders = new Map<string, string | number>();
  let endedBody: Buffer | undefined;

  const res = Object.assign(new EventEmitter(), {
    statusCode: 200,
    setHeader(k: string, v: string | number) {
      resHeaders.set(k.toLowerCase(), v);
    },
    getHeader(k: string) {
      return resHeaders.get(k.toLowerCase());
    },
    removeHeader(k: string) {
      resHeaders.delete(k.toLowerCase());
    },
    end(chunk?: Buffer | string) {
      if (chunk !== undefined) {
        endedBody = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      }
      return this;
    },
  }) as unknown as Response;

  const next = vi.fn();
  compressJsonMiddleware(req, res, next);
  expect(next).toHaveBeenCalledOnce();
  res.json(payload);

  return { statusCode: res.statusCode, headers: resHeaders, body: endedBody };
}

describe("performance infrastructure", () => {
  it("compresses large JSON payloads with brotli and supports 304 ETag revalidation", () => {
    const payload = {
      items: Array.from({ length: 20 }, (_, i) => ({
        id: `msg-${i}`,
        content: "Repeated payload text for high compression ratio test",
      })),
    };

    const first = runCompressMiddleware({ "accept-encoding": "gzip, br" }, payload);
    expect(first.statusCode).toBe(200);
    expect(first.headers.get("content-encoding")).toBe("br");
    expect(first.body).toBeDefined();
    const rawLen = Buffer.byteLength(JSON.stringify(payload));
    expect(first.body!.length).toBeLessThan(rawLen * 0.35);
    expect(JSON.parse(zlib.brotliDecompressSync(first.body!).toString("utf8"))).toEqual(payload);

    const etag = String(first.headers.get("etag"));
    expect(etag).toMatch(/^W\/"/);

    const second = runCompressMiddleware(
      { "accept-encoding": "br", "if-none-match": etag },
      payload,
    );
    expect(second.statusCode).toBe(304);
    expect(second.body).toBeUndefined();
  });

  it("supports gzip compression and skips compression below threshold", () => {
    const small = runCompressMiddleware({ "accept-encoding": "br, gzip" }, { ok: true });
    expect(small.headers.get("content-encoding")).toBeUndefined();

    const large = runCompressMiddleware(
      { "accept-encoding": "gzip" },
      { text: "hello world ".repeat(40) },
    );
    expect(large.headers.get("content-encoding")).toBe("gzip");
    expect(JSON.parse(zlib.gunzipSync(large.body!).toString("utf8"))).toEqual({
      text: "hello world ".repeat(40),
    });
  });

  it("caches and invalidates chat members", () => {
    setCachedChatMembers("chat-cache-1", ["u1", "u2"]);
    expect(chatMembersCache.get("chat-cache-1")?.set.has("u1")).toBe(true);
    expect(chatMembersCache.get("chat-cache-1")?.set.has("u3")).toBe(false);
    invalidateChatMembers("chat-cache-1");
    expect(chatMembersCache.get("chat-cache-1")).toBeUndefined();
  });

  it("normalizes chats and strips null/redundant fields in formatters", () => {
    const formattedMsg = formatMessage(
      {
        id: "m1",
        chatId: "c1",
        senderId: "u1",
        content: "hi",
        type: "TEXT",
        status: "SENT",
        clientMessageId: null,
        createdAt: "2026-05-27T10:00:00.000Z",
        mediaUrl: null,
      },
      { includeChatId: false, includeSender: false },
    );
    expect(formattedMsg).toEqual({
      id: "m1",
      senderId: "u1",
      content: "hi",
      type: "TEXT",
      status: "SENT",
      createdAt: "2026-05-27T10:00:00.000Z",
    });

    const listed = formatListUser({
      id: "u1",
      firstName: "Alex",
      lastName: "Reed",
      email: "alex@example.com",
      avatar: null,
      about: null,
      isOnline: true,
      lastSeen: "2026-05-27T10:00:00.000Z",
    });
    expect(listed).not.toHaveProperty("email");
    expect(listed).not.toHaveProperty("avatar");
    expect(listed).not.toHaveProperty("about");

    const { chat, users } = formatChat(
      {
        id: "c1",
        name: null,
        isGroup: false,
        lastMessageAt: "2026-05-27T10:00:00.000Z",
        members: [
          {
            userId: "u1",
            unreadCount: 0,
            user: { id: "u1", firstName: "Alex", lastName: "Reed", isOnline: true },
          },
          {
            userId: "u2",
            unreadCount: 3,
            user: { id: "u2", firstName: "Jamie", lastName: "Cox", isOnline: false },
          },
        ],
        messages: [],
      },
      "u1",
    );
    expect(chat.name).toBe("Jamie Cox");
    expect(chat.memberIds).toEqual(["u1", "u2"]);
    expect(Object.keys(users)).toEqual(["u1", "u2"]);
  });

  it("accepts both keyset composite cursors and UUID cursors", () => {
    const uuid = "550e8400-e29b-41d4-a716-446655440000";
    expect(messagesQuerySchema.parse({ cursor: uuid }).cursor).toBe(uuid);
    expect(messagesQuerySchema.parse({ cursor: `1716804000123_${uuid}` }).cursor).toBe(
      `1716804000123_${uuid}`,
    );
    expect(() => messagesQuerySchema.parse({ cursor: "not-a-cursor" })).toThrow();
  });

  it("compresses medium JSON payloads above 64 bytes with brotli", () => {
    const payload = {
      user: {
        id: "550e8400-e29b-41d4-a716-446655440000",
        firstName: "Alice",
        lastName: "Johnson",
        isOnline: true,
      },
    };
    const res = runCompressMiddleware({ "accept-encoding": "br" }, payload);
    expect(res.headers.get("content-encoding")).toBe("br");
    expect(res.body!.length).toBeLessThan(Buffer.byteLength(JSON.stringify(payload)));
  });

  it("uses compact base64url UUID JWTs and scopes refresh cookie to /api/auth", () => {
    const userId = crypto.randomUUID();
    const access = createAccessToken({ id: userId, email: "alice.johnson@example.com" });
    const refresh = createRefreshToken({ id: userId, email: "alice.johnson@example.com" });

    expect(access.length).toBeLessThan(200);
    expect(refresh.length).toBeLessThan(200);
    expect(verifyAccessToken(access).id).toBe(userId);
    expect(verifyRefreshToken(refresh).id).toBe(userId);
    expect(() => verifyAccessToken(refresh)).toThrow();
    expect(() => verifyRefreshToken(access)).toThrow();

    const setCalls: Array<{ name: string; opts: Record<string, unknown> }> = [];
    const clearCalls: Array<{ name: string; opts: Record<string, unknown> }> = [];
    const fakeRes = {
      cookie(name: string, _val: string, opts: Record<string, unknown>) {
        setCalls.push({ name, opts });
      },
      clearCookie(name: string, opts: Record<string, unknown>) {
        clearCalls.push({ name, opts });
      },
    } as unknown as Response;

    setAuthCookies(fakeRes, { id: userId, email: "alice@example.com" });
    clearAuthCookies(fakeRes);

    expect(setCalls.find((c) => c.name === ACCESS_COOKIE)?.opts.path).toBe("/");
    expect(setCalls.find((c) => c.name === REFRESH_COOKIE)?.opts.path).toBe(REFRESH_COOKIE_PATH);
    expect(clearCalls.find((c) => c.name === ACCESS_COOKIE)?.opts.path).toBe("/");
    expect(clearCalls.find((c) => c.name === REFRESH_COOKIE)?.opts.path).toBe(REFRESH_COOKIE_PATH);
  });

  it("strips HTML-only helmet and ratelimit headers and supports CORS caching + 304 ETag", async () => {
    const app = createApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const bootRes = await fetch(`${baseUrl}/api/auth/bootstrap`, {
        headers: { "x-wire": "2", origin: "http://localhost:5173" },
      });
      expect(bootRes.status).toBe(200);
      expect(bootRes.headers.get("content-security-policy")).toBeNull();
      expect(bootRes.headers.get("x-dns-prefetch-control")).toBeNull();
      expect(bootRes.headers.get("x-download-options")).toBeNull();
      expect(bootRes.headers.get("x-permitted-cross-domain-policies")).toBeNull();
      expect(bootRes.headers.get("origin-agent-cluster")).toBeNull();
      expect(bootRes.headers.get("ratelimit-limit")).toBeNull();
      expect(bootRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(bootRes.headers.get("x-wire")).toBe("2");

      const etag = bootRes.headers.get("etag");
      expect(etag).toBeTruthy();
      const setCookies = bootRes.headers.getSetCookie();
      const csrfCookie = setCookies.find((c) => c.startsWith("messaging_csrf="))?.split(";")[0];
      expect(csrfCookie).toBeTruthy();

      const wireBody = await bootRes.json();
      expect(wireBody).toMatchObject({ w: 2, k: "b", a: 0 });

      const revalRes = await fetch(`${baseUrl}/api/auth/bootstrap`, {
        headers: {
          "x-wire": "2",
          "if-none-match": etag!,
          cookie: csrfCookie!,
        },
      });
      expect(revalRes.status).toBe(304);
      expect(await revalRes.text()).toBe("");

      const preflight = await fetch(`${baseUrl}/api/chats`, {
        method: "OPTIONS",
        headers: {
          origin: "http://localhost:5173",
          "access-control-request-method": "GET",
          "access-control-request-headers": "x-wire",
        },
      });
      expect(preflight.headers.get("access-control-max-age")).toBe("86400");
      expect(preflight.headers.get("access-control-expose-headers")).toContain("ETag");
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });

  it("losslessly round-trips X-Wire: 2 payloads across users, chats, messages, and bootstrap", () => {
    const u1 = crypto.randomUUID();
    const u2 = crypto.randomUUID();
    const u3 = crypto.randomUUID();
    const c1 = crypto.randomUUID();
    const c2 = crypto.randomUUID();
    const m1 = crypto.randomUUID();
    const m2 = crypto.randomUUID();
    const m3 = crypto.randomUUID();

    expect(b64ToUuid(uuidToB64(u1))).toBe(u1);
    expect(b64ToUuid(uuidToB64("non-uuid"))).toBe("non-uuid");

    const usersList = [
      {
        id: u1,
        firstName: "Alice",
        lastName: "Reed",
        isOnline: true,
        lastSeen: "2026-05-27T10:00:00.123Z",
        avatar: "https://res.cloudinary.com/demo/image/upload/v1/a.jpg",
        about: "Hey there",
      },
      {
        id: u2,
        firstName: "Bob",
        lastName: "Cox",
        isOnline: false,
        lastSeen: "2026-05-27T09:55:00.000Z",
        about: "Busy",
      },
      {
        id: u3,
        firstName: "Cara",
        lastName: "Lin",
        isOnline: true,
        lastSeen: "2026-05-27T09:50:00.000Z",
      },
    ];
    const wireUsers = encodeWireUsers(usersList);
    expect(decodeWirePayload(wireUsers)).toEqual({ users: usersList });

    const chatsPayload = {
      chats: [
        {
          id: c1,
          name: "Bob Cox",
          isGroup: false,
          lastMessageAt: "2026-05-27T10:01:00.456Z",
          unreadCount: 2,
          memberIds: [u1, u2],
          lastMessage: {
            id: m1,
            senderId: u2,
            content: "Hello there!",
            type: "TEXT",
            status: "DELIVERED",
            createdAt: "2026-05-27T10:01:00.456Z",
          },
        },
        {
          id: c2,
          name: "Team",
          isGroup: true,
          lastMessageAt: "2026-05-27T09:59:00.000Z",
          unreadCount: 0,
          memberIds: [u1, u2, u3],
          lastMessage: null,
        },
      ],
      users: {
        [u1]: {
          id: u1,
          firstName: "Alice",
          lastName: "Reed",
          isOnline: true,
          lastSeen: "2026-05-27T10:00:00.123Z",
          avatar: "https://res.cloudinary.com/demo/image/upload/v1/a.jpg",
        },
        [u2]: {
          id: u2,
          firstName: "Bob",
          lastName: "Cox",
          isOnline: false,
          lastSeen: "2026-05-27T09:55:00.000Z",
        },
        [u3]: {
          id: u3,
          firstName: "Cara",
          lastName: "Lin",
          isOnline: true,
          lastSeen: "2026-05-27T09:50:00.000Z",
        },
      },
    };
    const wireChats = encodeWireChats(chatsPayload);
    expect(decodeWirePayload(wireChats)).toEqual(chatsPayload);

    const messagesPayload = {
      messages: [
        {
          id: m1,
          senderId: u1,
          content: "First",
          type: "TEXT",
          status: "READ",
          createdAt: "2026-05-27T10:00:00.000Z",
          clientMessageId: "cmsg-1",
        },
        {
          id: m2,
          senderId: u2,
          content: "https://res.cloudinary.com/demo/image/upload/pic.png",
          type: "IMAGE",
          status: "SENT",
          createdAt: "2026-05-27T10:01:00.456Z",
          media: {
            url: "https://res.cloudinary.com/demo/image/upload/pic.png",
            mimeType: "image/png",
            size: 12345,
          },
        },
        {
          id: m3,
          senderId: u1,
          content: "https://res.cloudinary.com/demo/image/upload/pic2.png",
          type: "IMAGE",
          status: "DELIVERED",
          createdAt: "2026-05-27T10:02:00.000Z",
          media: {
            url: "https://res.cloudinary.com/demo/image/upload/pic2.png",
            mimeType: null,
            size: null,
          },
        },
      ],
      senders: {
        [u1]: {
          id: u1,
          firstName: "Alice",
          lastName: "Reed",
          avatar: "https://res.cloudinary.com/demo/image/upload/v1/a.jpg",
        },
        [u2]: {
          id: u2,
          firstName: "Bob",
          lastName: "Cox",
        },
      },
      nextCursor: `1779876000000_${m1}`,
    };
    const wireMsgs = encodeWireMessages(messagesPayload);
    expect(decodeWirePayload(wireMsgs)).toEqual(messagesPayload);

    const omittedSendersPayload = {
      messages: messagesPayload.messages,
      nextCursor: null,
    };
    expect(decodeWirePayload(encodeWireMessages(omittedSendersPayload))).toEqual(
      omittedSendersPayload,
    );

    const bootPayload = {
      authenticated: true as const,
      csrfToken: "csrf-token-123",
      user: {
        id: u1,
        firstName: "Alice",
        lastName: "Reed",
        email: "alice@example.com",
        avatar: "https://res.cloudinary.com/demo/image/upload/v1/a.jpg",
        about: "Hey there",
        isOnline: true,
        lastSeen: "2026-05-27T10:00:00.123Z",
      },
      chats: chatsPayload.chats,
      users: chatsPayload.users,
      activeChatId: c1,
      activeMessages: messagesPayload,
    };
    const wireBoot = encodeWireBootstrap(bootPayload);
    expect(decodeWirePayload(wireBoot)).toEqual(bootPayload);

    const stdBytes = Buffer.byteLength(JSON.stringify(bootPayload));
    const wireBytes = Buffer.byteLength(JSON.stringify(wireBoot));
    expect(wireBytes).toBeLessThan(stdBytes * 0.55);
  });
});
