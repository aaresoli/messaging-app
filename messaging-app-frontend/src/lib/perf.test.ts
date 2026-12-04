import { describe, expect, it } from "vitest";
import { moveChatToTopOrUpdate } from "../contexts/SocketProvider";
import { formatRelative, formatTime } from "./time";
import type { Chat } from "../types";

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
});
