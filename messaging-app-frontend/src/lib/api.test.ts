import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  apiFetch,
  clearApiCache,
  fetchBootstrap,
  setCsrfToken,
} from "./api";
import { b64ToUuid, decodeWirePayload, uuidToB64 } from "./httpWire";
import { decodeWire3 } from "./httpWire3";

describe("frontend http wire codec and api cache", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    clearApiCache();
    setCsrfToken("test-csrf-token");
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("round-trips UUIDs to 22-char base64url in pure JS", () => {
    const uuid = "550e8400-e29b-41d4-a716-446655440000";
    const encoded = uuidToB64(uuid);
    expect(encoded).toHaveLength(22);
    expect(b64ToUuid(encoded)).toBe(uuid);
    expect(uuidToB64("plain-id")).toBe("plain-id");
    expect(b64ToUuid("plain-id")).toBe("plain-id");
  });

  it("decodes X-Wire: 2 payloads and caches ETag for 304 revalidation", async () => {
    const u1 = "550e8400-e29b-41d4-a716-446655440001";
    const u2 = "550e8400-e29b-41d4-a716-446655440002";
    const c1 = "550e8400-e29b-41d4-a716-446655440003";
    const m1 = "550e8400-e29b-41d4-a716-446655440004";
    const t0 = 1779876000000;

    const wireChats = {
      w: 2,
      k: "c",
      t: t0,
      u: [
        [uuidToB64(u1), "Alice", "Reed", 1, 0],
        [uuidToB64(u2), "Bob", "Cox", 0, -5000],
      ],
      c: [[uuidToB64(c1), "Bob Cox", 0, 1000, 1, [0, 1]]],
    };

    const wireMsgsNoSenders = {
      w: 2,
      k: "m",
      t: t0,
      u: [uuidToB64(u1)],
      m: [[uuidToB64(m1), 0, "hello", 1000, 0]],
      o: 1,
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(wireChats), {
          status: 200,
          headers: { "Content-Type": "application/json", ETag: 'W/"chats-1"' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 304,
          headers: { ETag: 'W/"chats-1"' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(wireMsgsNoSenders), {
          status: 200,
          headers: { "Content-Type": "application/json", ETag: 'W/"msgs-1"' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: { id: m1 } }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(wireChats), {
          status: 200,
          headers: { "Content-Type": "application/json", ETag: 'W/"chats-2"' },
        }),
      );

    globalThis.fetch = fetchMock as unknown as typeof fetch;

    // 1. Cold GET /api/chats -> sends x-wire: 3, decodes payload, caches ETag
    const first = await apiFetch<{ chats: Array<{ id: string }>; users: Record<string, unknown> }>(
      "/api/chats",
    );
    expect(first.chats[0].id).toBe(c1);
    expect(Object.keys(first.users)).toEqual([u1, u2]);
    const firstHeaders = new Headers((fetchMock.mock.calls[0][1] as RequestInit).headers);
    expect(firstHeaders.get("x-wire")).toBe("3");
    expect(firstHeaders.get("if-none-match")).toBeNull();

    // 2. Warm GET /api/chats -> sends If-None-Match, gets 304, returns cached object
    const second = await apiFetch<typeof first>("/api/chats");
    expect(second).toEqual(first);
    const secondHeaders = new Headers((fetchMock.mock.calls[1][1] as RequestInit).headers);
    expect(secondHeaders.get("if-none-match")).toBe('W/"chats-1"');

    // 3. GET messages for known chat members automatically passes senders=0
    const msgs = await apiFetch<{ messages: Array<{ id: string; senderId: string }>; senders?: unknown }>(
      `/api/chats/${c1}/messages?limit=30`,
    );
    expect(fetchMock.mock.calls[2][0]).toContain(`/api/chats/${c1}/messages?limit=30&senders=0`);
    expect(msgs.messages[0]).toMatchObject({ id: m1, senderId: u1, content: "hello" });
    expect(msgs.senders).toBeUndefined();

    // 4. Mutation invalidates cached /api/chats ETag
    await apiFetch(`/api/chats/${c1}/messages`, {
      method: "POST",
      body: { content: "hi", type: "TEXT" },
    });
    await apiFetch("/api/chats");
    const afterMutHeaders = new Headers((fetchMock.mock.calls[4][1] as RequestInit).headers);
    expect(afterMutHeaders.get("if-none-match")).toBeNull();
  });

  it("supports ETag 304 and wire-2 decoding in fetchBootstrap", async () => {
    const bootWire = { w: 2, k: "b", a: 0, csrf: "new-csrf-42" };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(bootWire), {
          status: 200,
          headers: { ETag: 'W/"boot-1"' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 304,
          headers: { ETag: 'W/"boot-1"' },
        }),
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const first = await fetchBootstrap();
    expect(first).toEqual({ authenticated: false, csrfToken: "new-csrf-42" });

    const second = await fetchBootstrap();
    expect(second).toEqual(first);
    const secondHeaders = (fetchMock.mock.calls[1][1] as RequestInit).headers as Record<string, string>;
    expect(secondHeaders["If-None-Match"]).toBe('W/"boot-1"');
    expect(secondHeaders["x-wire"]).toBe("3");

    expect(decodeWirePayload({ ok: true })).toEqual({ ok: true });
  });

  it("decodes binary application/x-w3 responses and enriches compact text ack", async () => {
    const c1 = "550e8400-e29b-41d4-a716-446655440010";
    const m1 = "550e8400-e29b-41d4-a716-446655440011";

    // Build 24-byte MSG_ACK_TEXT frame: 0x35 + 16-byte UUID + uvarint(tsMs) + status(0)
    const ackBytes: number[] = [0x35];
    const hex = m1.replace(/-/g, "");
    for (let i = 0; i < 16; i++) {
      ackBytes.push(parseInt(hex.slice(i * 2, i * 2 + 2), 16));
    }
    let ts = 1779876000123;
    while (ts >= 128) {
      ackBytes.push((ts % 128) | 0x80);
      ts = Math.floor(ts / 128);
    }
    ackBytes.push(ts, 0);
    const ackBuf = new Uint8Array(ackBytes);
    expect(ackBuf).toHaveLength(24);
    expect(decodeWire3(ackBuf)).toEqual({
      message: {
        id: m1,
        createdAt: "2026-05-27T10:00:00.123Z",
        status: "SENT",
        type: "TEXT",
      },
    });

    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(ackBuf, {
        status: 201,
        headers: { "Content-Type": "application/x-w3" },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await apiFetch<{
      message: {
        id: string;
        chatId?: string;
        content?: string;
        clientMessageId?: string;
        createdAt: string;
        status: string;
      };
    }>(`/api/chats/${c1}/messages`, {
      method: "POST",
      body: { content: "ping", type: "TEXT", clientMessageId: "cmsg-99" },
    });

    expect(result.message).toMatchObject({
      id: m1,
      chatId: c1,
      content: "ping",
      clientMessageId: "cmsg-99",
      createdAt: "2026-05-27T10:00:00.123Z",
      status: "SENT",
    });
  });

  it("lazy-loads legacy httpWire decoder only when w === 2 JSON is returned", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ w: 2, k: "b", a: 0, csrf: "legacy-csrf" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const boot = await fetchBootstrap();
    expect(boot).toEqual({ authenticated: false, csrfToken: "legacy-csrf" });
  });
});
