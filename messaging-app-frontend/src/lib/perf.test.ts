import {
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
  useMutation,
  useQuery,
} from "./query";
import { useVirtualizer } from "./virtual";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SocketProvider,
  moveChatToTopOrUpdate,
  useSocketActions,
} from "../contexts/SocketProvider";
import {
  W3_ACK_SUBTYPE,
  W3_MAGIC,
  decodeW3Packet,
  encodeW3Ack,
  encodeW3Event,
} from "./socketBinaryParser";
import { setCsrfToken } from "./api";
import { shouldEmitReadReceipt, shouldEmitStopTyping } from "./messages";
import { formatRelative, formatTime } from "./time";
import {
  WIRE_EVENT,
  b64ToUuid,
  createWireClientSession,
  decodeJoinAck,
  decodeSendAck,
  decodeWireChatUpdated,
  decodeWireMessageNew,
  decodeWirePresence,
  encodeChatRef,
  encodeWireSendMessage,
  uuidToB64,
} from "./socketWire";
import type { Chat } from "../types";

const mockSocketState = vi.hoisted(() => {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  const ioHandlers = new Map<string, Array<(...args: unknown[]) => void>>();
  const emit = vi.fn();
  const disconnect = vi.fn();
  const socket = {
    connected: true,
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      const list = handlers.get(event) ?? [];
      list.push(cb);
      handlers.set(event, list);
      return socket;
    }),
    off: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      handlers.set(event, (handlers.get(event) ?? []).filter((fn) => fn !== cb));
      return socket;
    }),
    emit,
    disconnect,
    io: {
      on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
        const list = ioHandlers.get(event) ?? [];
        list.push(cb);
        ioHandlers.set(event, list);
        return socket.io;
      }),
    },
  };
  return { handlers, ioHandlers, emit, disconnect, socket };
});

vi.mock("../lib/socketClient", () => ({
  io: vi.fn(() => mockSocketState.socket),
}));

const mockAuthUser = {
  id: "11111111-1111-4111-8111-111111111111",
  firstName: "Alex",
  lastName: "Reed",
  email: "alex@example.com",
};

vi.mock("../contexts/AuthProvider", () => ({
  useAuth: () => ({
    user: mockAuthUser,
  }),
}));

const makeChat = (id: string, lastMessageAt: string): Chat => ({
  id,
  name: `Chat ${id}`,
  isGroup: false,
  lastMessageAt,
  unreadCount: 0,
  memberIds: ["u1", "u2"],
  lastMessage: null,
});

describe("frontend performance helpers", () => {
  beforeEach(() => {
    mockSocketState.handlers.clear();
    mockSocketState.ioHandlers.clear();
    mockSocketState.emit.mockReset();
    mockSocketState.disconnect.mockReset();
    mockSocketState.socket.connected = true;
  });

  it("moves updated chat to top without full array sort", () => {
    const chats = [
      makeChat("c1", "2026-05-27T10:03:00.000Z"),
      makeChat("c2", "2026-05-27T10:02:00.000Z"),
      makeChat("c3", "2026-05-27T10:01:00.000Z"),
    ];

    const updated = moveChatToTopOrUpdate(chats, "c3", (c) => ({
      ...c,
      unreadCount: 1,
      lastMessageAt: "2026-05-27T10:04:00.000Z",
    }));

    expect(updated?.map((c) => c.id)).toEqual(["c3", "c1", "c2"]);
    expect(updated?.[0].unreadCount).toBe(1);
  });

  it("formats and caches timestamps deterministically", () => {
    const ts = "2026-05-27T10:15:00.000Z";
    const first = formatTime(ts);
    const second = formatTime(ts);
    expect(first).toBe(second);
    expect(first.length).toBeGreaterThan(0);

    expect(formatRelative(new Date(Date.now() - 5_000).toISOString())).toBe("now");
    expect(formatRelative(new Date(Date.now() - 120_000).toISOString())).toBe("2m");
  });

  it("decodes and encodes compact w=2 socket wire payloads accurately", () => {
    const u2 = "22222222-2222-4222-8222-222222222222";
    const c1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const m1 = "99999999-9999-4999-8999-999999999999";
    const tsMs = Date.parse("2026-05-27T10:00:00.123Z");

    expect(b64ToUuid(uuidToB64(c1))).toBe(c1);
    expect(decodeJoinAck([1, 3])).toBe(3);
    expect(decodeJoinAck([0, "err"])).toBeNull();

    const aliasMap = new Map([[c1, 0]]);
    const reverseMap = new Map([[0, c1]]);
    expect(encodeChatRef(c1, aliasMap)).toBe(0);
    expect(encodeChatRef(u2, aliasMap)).toBe(uuidToB64(u2));

    expect(encodeWireSendMessage(c1, "Hi!", m1, aliasMap)).toEqual([
      0,
      "Hi!",
      uuidToB64(m1),
    ]);

    expect(decodeSendAck([1, uuidToB64(m1), tsMs])).toEqual({
      ok: true,
      id: m1,
      createdAt: "2026-05-27T10:00:00.123Z",
      status: "SENT",
    });

    expect(
      decodeWireMessageNew([uuidToB64(m1), 0, uuidToB64(u2), "Hi!", tsMs, 0], reverseMap),
    ).toEqual({
      id: m1,
      chatId: c1,
      senderId: u2,
      content: "Hi!",
      type: "TEXT",
      status: "SENT",
      createdAt: "2026-05-27T10:00:00.123Z",
    });

    expect(
      decodeWireChatUpdated(
        [uuidToB64(c1), uuidToB64(m1), uuidToB64(u2), "photo", tsMs, 1, ["https://cdn/a.png", "image/png", 99]],
        reverseMap,
      ),
    ).toEqual({
      id: m1,
      chatId: c1,
      senderId: u2,
      content: "photo",
      type: "IMAGE",
      status: "SENT",
      createdAt: "2026-05-27T10:00:00.123Z",
      media: { url: "https://cdn/a.png", mimeType: "image/png", size: 99 },
    });

    expect(decodeWirePresence([uuidToB64(u2), 1])).toEqual({
      userId: u2,
      isOnline: true,
    });
    expect(decodeWirePresence([uuidToB64(u2), 0, tsMs])).toEqual({
      userId: u2,
      isOnline: false,
      lastSeen: "2026-05-27T10:00:00.123Z",
    });

    // Full stateful session with user aliases & delta timestamps
    const session = createWireClientSession();
    const t0 = tsMs - 500;
    expect(session.applyJoinAck(c1, [1, 0, t0, [[0, uuidToB64(u2)]]])).toBe(0);
    expect(session.decodeSendAck([1, uuidToB64(m1), 500])).toEqual({
      ok: true,
      id: m1,
      createdAt: "2026-05-27T10:00:00.123Z",
      status: "SENT",
    });
    expect(session.decodeTyping([0, 0])).toEqual({ chatId: c1, userId: u2 });
    expect(session.decodeRead([0, 0, 500])).toEqual({
      chatId: c1,
      userId: u2,
      readAt: "2026-05-27T10:00:00.123Z",
    });
    expect(session.decodeMessageNew([uuidToB64(m1), 0, 0, "yo", 500])).toEqual({
      id: m1,
      chatId: c1,
      senderId: u2,
      content: "yo",
      type: "TEXT",
      status: "SENT",
      createdAt: "2026-05-27T10:00:00.123Z",
    });
    expect(session.decodePresence([[1, uuidToB64(c1)], 1])).toEqual({
      userId: c1,
      isOnline: true,
    });
    expect(session.decodePresence([1, 0, 500])).toEqual({
      userId: c1,
      isOnline: false,
      lastSeen: "2026-05-27T10:00:00.123Z",
    });

    // The whole ID goes out, and stays the same after a reconnect
    const sentId = () => session.encodeSendMessage(c1, "hi", m1)[2];
    expect(b64ToUuid(sentId()!)).toBe(m1);
    session.reset();
    expect(b64ToUuid(sentId()!)).toBe(m1);

    // w=3 binary packet codec round-trip
    const binMn = encodeW3Event("mn", [m1, 0, 0, "binary hello", 500])!;
    expect(binMn[0]).toBe(W3_MAGIC);
    expect(decodeW3Packet(binMn).data).toEqual(["mn", [m1, 0, 0, "binary hello", 500]]);
    const binAck = encodeW3Ack(W3_ACK_SUBTYPE.MS, 2, [1, m1, 500]);
    expect(decodeW3Packet(binAck)).toEqual({ type: 3, id: 2, data: [[1, m1, 500]] });
  });

  it("evaluates stopTyping and markChatRead deduplication helpers", () => {
    expect(shouldEmitStopTyping(undefined)).toBe(false);
    expect(shouldEmitStopTyping(10_000)).toBe(true);

    expect(shouldEmitReadReceipt(undefined, 0, "m1", 10_000)).toBe(true);
    expect(shouldEmitReadReceipt({ sentAt: 10_000, lastMsgId: "m1" }, 0, "m1", 10_500)).toBe(false);
    expect(shouldEmitReadReceipt({ sentAt: 10_000, lastMsgId: "m1" }, 2, "m1", 10_500)).toBe(true);
    expect(shouldEmitReadReceipt({ sentAt: 10_000, lastMsgId: "m1" }, 0, "m2", 10_500)).toBe(true);
    expect(shouldEmitReadReceipt({ sentAt: 10_000, lastMsgId: "m1" }, 0, "m1", 16_000)).toBe(true);
  });

  it("deduplicates stopTyping/markChatRead and uses per-socket integer aliases in SocketProvider", async () => {
    const queryClient = new QueryClient();
    const chatId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const msgId = "99999999-9999-4999-8999-999999999999";
    queryClient.setQueryData<Chat[]>(["chats"], [
      {
        ...makeChat(chatId, "2026-05-27T10:00:00.000Z"),
        unreadCount: 2,
        lastMessage: {
          id: msgId,
          senderId: "22222222-2222-4222-8222-222222222222",
          content: "Hey",
          type: "TEXT",
          status: "SENT",
          createdAt: "2026-05-27T10:00:00.000Z",
        },
      },
    ]);

    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(SocketProvider, null, children),
      );

    const { result } = renderHook(() => useSocketActions(), { wrapper });

    // stopTyping without prior startTyping must NOT emit anything
    act(() => {
      result.current.stopTyping(chatId);
    });
    expect(mockSocketState.emit).not.toHaveBeenCalled();

    // joinChat negotiates aliasId = 0 via ack (with t0Ms + member user aliases)
    mockSocketState.emit.mockImplementationOnce((_ev, _payload, ack?: (v: unknown) => void) => {
      ack?.([1, 0, Date.now(), [[0, uuidToB64("22222222-2222-4222-8222-222222222222")]]]);
    });
    act(() => {
      result.current.joinChat(chatId);
    });
    expect(mockSocketState.emit).toHaveBeenCalledWith(
      WIRE_EVENT.CHAT_JOIN,
      [uuidToB64(chatId)],
      expect.any(Function),
    );

    // Subsequent startTyping & stopTyping use integer alias 0
    act(() => {
      result.current.startTyping(chatId);
      result.current.stopTyping(chatId);
      result.current.stopTyping(chatId); // duplicate stopTyping skipped
    });
    expect(mockSocketState.emit).toHaveBeenCalledWith(WIRE_EVENT.TYPING_START, 0);
    expect(mockSocketState.emit).toHaveBeenCalledWith(WIRE_EVENT.TYPING_STOP, 0);
    expect(
      mockSocketState.emit.mock.calls.filter(([ev]) => ev === WIRE_EVENT.TYPING_STOP),
    ).toHaveLength(1);

    // markChatRead emits once with alias 0 and deduplicates immediate repeat
    act(() => {
      result.current.markChatRead(chatId);
      result.current.markChatRead(chatId);
    });
    expect(
      mockSocketState.emit.mock.calls.filter(([ev]) => ev === WIRE_EVENT.MESSAGE_READ),
    ).toEqual([[WIRE_EVENT.MESSAGE_READ, 0]]);

    // A send that loses its connection goes again over HTTP. If that fails too, the retry carries the same ID
    const message = { chatId, content: "hi", clientMessageId: msgId };
    const before = mockSocketState.handlers.get("disconnect")?.length;
    setCsrfToken("token");
    const request = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    const lost = result.current.sendTextMessage(message);
    act(() => mockSocketState.handlers.get("disconnect")?.forEach((fn) => fn("transport close")));
    await expect(lost).rejects.toThrow("Not sent");
    expect(request).toHaveBeenCalledOnce();
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({ clientMessageId: msgId });
    request.mockRestore();
    expect(mockSocketState.handlers.get("disconnect")).toHaveLength(before ?? 0);
    mockSocketState.emit.mockImplementationOnce((_ev, _payload, ack?: (v: unknown) => void) => {
      ack?.([1, uuidToB64(msgId), Date.now()]);
    });
    await expect(result.current.sendTextMessage(message)).resolves.toMatchObject({ id: msgId });
    const sends = mockSocketState.emit.mock.calls.filter(([ev]) => ev === WIRE_EVENT.MESSAGE_SEND);
    expect(sends.map(([, payload]) => payload[2])).toEqual([uuidToB64(msgId), uuidToB64(msgId)]);
  });
});

describe("lean zero-dep runtime replacements", () => {
  it("hydrates fresh QueryClient cache without refetching and supports infinite/mutation flows", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: 20_000, retry: 0 } },
    });
    client.setQueryData(["chats"], [{ id: "c1" }]);
    // Returning undefined from updater must leave cache intact
    client.setQueryData(["chats"], () => undefined);
    expect(client.getQueryData(["chats"])).toEqual([{ id: "c1" }]);

    const chatsFn = vi.fn(async () => [{ id: "c2" }]);
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);

    const { result } = renderHook(
      () => useQuery({ queryKey: ["chats"], queryFn: chatsFn }),
      { wrapper },
    );
    expect(result.current.data).toEqual([{ id: "c1" }]);
    expect(chatsFn).not.toHaveBeenCalled();

    // invalidateQueries marks stale and triggers refetch
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["chats"] });
    });
    await vi.waitFor(() => {
      expect(result.current.data).toEqual([{ id: "c2" }]);
    });
    expect(chatsFn).toHaveBeenCalledTimes(1);

    // Infinite query pagination
    const pageFn = vi.fn(async ({ pageParam }: { pageParam: string | null }) => ({
      items: [pageParam ?? "p1"],
      nextCursor: pageParam === null ? "c2" : null,
    }));
    const inf = renderHook(
      () =>
        useInfiniteQuery({
          queryKey: ["msgs"],
          initialPageParam: null as string | null,
          queryFn: pageFn,
          getNextPageParam: (p) => p.nextCursor,
        }),
      { wrapper },
    );
    await vi.waitFor(() => {
      expect(inf.result.current.data?.pages).toHaveLength(1);
    });
    expect(inf.result.current.hasNextPage).toBe(true);
    await act(async () => {
      await inf.result.current.fetchNextPage();
    });
    expect(inf.result.current.data?.pages.map((p) => p.items[0])).toEqual(["p1", "c2"]);
    expect(inf.result.current.hasNextPage).toBe(false);

    // Mutation
    const onSuccess = vi.fn();
    const mut = renderHook(
      () =>
        useMutation({
          mutationFn: async (v: string) => v.toUpperCase(),
          onSuccess,
        }),
      { wrapper },
    );
    await act(async () => {
      await mut.result.current.mutateAsync("ok");
    });
    expect(onSuccess).toHaveBeenCalledWith("OK", "ok");
  });

  it("virtualizes large lists around initialOffset and handles empty lists", () => {
    const empty = renderHook(() =>
      useVirtualizer({
        count: 0,
        getScrollElement: () => null,
        estimateSize: () => 50,
        getItemKey: (i) => i,
      }),
    );
    expect(empty.result.current.getTotalSize()).toBe(0);
    expect(empty.result.current.getVirtualItems()).toEqual([]);

    const { result } = renderHook(() =>
      useVirtualizer({
        count: 100,
        getScrollElement: () => null,
        estimateSize: () => 50,
        getItemKey: (i) => `k-${i}`,
        initialOffset: 2500,
        overscan: 2,
      }),
    );
    expect(result.current.getTotalSize()).toBe(5000);
    const items = result.current.getVirtualItems();
    expect(items[0].index).toBe(48);
    expect(items[0].start).toBe(2400);
    expect(items[items.length - 1].index).toBe(63);
  });

  it("handles Engine.IO v4 / Socket.IO v4 handshake, ping/pong, events, acks, and errors", async () => {
    const { Socket } = await vi.importActual<typeof import("./socketClient")>(
      "./socketClient",
    );
    const sent: string[] = [];
    let latestWs: {
      readyState: number;
      onopen: (() => void) | null;
      onmessage: ((ev: { data: string }) => void) | null;
      onerror: (() => void) | null;
      onclose: (() => void) | null;
      send: (data: string) => void;
      close: () => void;
    } | null = null;

    class MockWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      url: string;
      constructor(url: string) {
        this.url = url;
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        latestWs = this;
      }
      send(data: string) {
        sent.push(data);
      }
      close() {
        this.readyState = 3;
        this.onclose?.();
      }
    }

    vi.stubGlobal("WebSocket", MockWebSocket);
    try {
      const sock = new Socket("http://localhost:3000", {
        auth: { w: 2 },
        reconnection: false,
      });
      const onConnect = vi.fn();
      const onMsg = vi.fn();
      const onErr = vi.fn();
      const onAck = vi.fn();
      sock.on("connect", onConnect);
      sock.on("mn", onMsg);
      sock.on("connect_error", onErr);

      expect(latestWs).not.toBeNull();
      latestWs!.onopen?.();
      latestWs!.onmessage?.({
        data: '0{"sid":"s1","pingInterval":45000,"pingTimeout":20000}',
      });
      expect(sent).toContain('40{"w":2}');

      latestWs!.onmessage?.({ data: '40{"sid":"s2"}' });
      expect(sock.connected).toBe(true);
      expect(onConnect).toHaveBeenCalledTimes(1);

      latestWs!.onmessage?.({ data: "2" });
      expect(sent).toContain("3");

      sock.emit("ms", [0, "hi"], onAck);
      expect(sent).toContain('420["ms",[0,"hi"]]');
      latestWs!.onmessage?.({ data: '430[[1,"id1",100]]' });
      expect(onAck).toHaveBeenCalledWith([1, "id1", 100]);

      latestWs!.onmessage?.({ data: '42["mn",["id1",0,"u1","hi",100,0]]' });
      expect(onMsg).toHaveBeenCalledWith(["id1", 0, "u1", "hi", 100, 0]);

      sock.disconnect();
      expect(sent).toContain("41");
      expect(sock.connected).toBe(false);

      sock.connect();
      latestWs!.onmessage?.({ data: '44{"message":"Unauthorized"}' });
      expect(onErr).toHaveBeenCalledWith(expect.objectContaining({ message: "Unauthorized" }));
      expect(sock.connected).toBe(false);
      sock.disconnect();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("handles w=3 binary WebSocket frames in socketClient", async () => {
    const { Socket } = await vi.importActual<typeof import("./socketClient")>(
      "./socketClient",
    );
    const sent: Array<string | Uint8Array> = [];
    let latestWs: {
      binaryType?: string;
      onopen: (() => void) | null;
      onmessage: ((ev: { data: string | ArrayBuffer | Uint8Array }) => void) | null;
      send: (data: string | Uint8Array) => void;
      close: () => void;
    } | null = null;

    class MockBinaryWs {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      readyState = 1;
      binaryType = "blob";
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string | ArrayBuffer | Uint8Array }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor() {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        latestWs = this;
      }
      send(data: string | Uint8Array) {
        sent.push(data);
      }
      close() {
        this.readyState = 3;
        this.onclose?.();
      }
    }

    vi.stubGlobal("WebSocket", MockBinaryWs);
    try {
      const sock = new Socket("http://localhost:3000", {
        auth: { w: 3 },
        reconnection: false,
      });
      const onMn = vi.fn();
      const onAck = vi.fn();
      sock.on("mn", onMn);

      latestWs!.onopen?.();
      latestWs!.onmessage?.({ data: '0{"sid":"s1","pingInterval":60000,"pingTimeout":20000}' });
      expect(sent).toContain('40{"w":3}');
      latestWs!.onmessage?.({ data: '40{"sid":"s2"}' });

      sock.emit("ms", [0, "bin msg", "k1"], onAck);
      const lastSent = sent[sent.length - 1];
      expect(lastSent).toBeInstanceOf(Uint8Array);
      expect((lastSent as Uint8Array)[0]).toBe(W3_MAGIC);

      const ackFrame = encodeW3Ack(W3_ACK_SUBTYPE.MS, 0, [
        1,
        "99999999-9999-4999-8999-999999999999",
        42,
      ]);
      latestWs!.onmessage?.({ data: new Uint8Array(ackFrame).buffer });
      expect(onAck).toHaveBeenCalledWith([1, "99999999-9999-4999-8999-999999999999", 42]);

      const mnFrame = encodeW3Event("mn", [
        "99999999-9999-4999-8999-999999999999",
        0,
        0,
        "hello",
        42,
      ])!;
      latestWs!.onmessage?.({ data: mnFrame });
      expect(onMn).toHaveBeenCalledWith([
        "99999999-9999-4999-8999-999999999999",
        0,
        0,
        "hello",
        42,
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
