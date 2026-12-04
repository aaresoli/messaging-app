import { EventEmitter } from "node:events";
import zlib from "node:zlib";
import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { compressJsonMiddleware } from "../src/middleware/compress.js";
import { messagesQuerySchema } from "../src/schemas.js";
import {
  chatMembersCache,
  invalidateChatMembers,
  setCachedChatMembers,
} from "../src/services/cache.js";
import { formatChat, formatListUser, formatMessage } from "../src/services/formatters.js";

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
});
