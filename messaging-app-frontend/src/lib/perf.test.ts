import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SocketProvider,
  moveChatToTopOrUpdate,
  useSocketActions,
} from "../contexts/SocketProvider";
import { shouldEmitReadReceipt, shouldEmitStopTyping } from "./messages";
import { formatRelative, formatTime } from "./time";
import {
  WIRE_EVENT,
  b64ToUuid,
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

vi.mock("socket.io-client", () => ({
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

    // joinChat negotiates aliasId = 0 via ack
    mockSocketState.emit.mockImplementationOnce((_ev, _payload, ack?: (v: unknown) => void) => {
      ack?.([1, 0]);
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
  });
});
