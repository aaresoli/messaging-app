import { describe, expect, it } from "vitest";
import {
  mergeNewestPage,
  messagesInOrder,
  upsertMessage,
  type MessagesInfiniteData,
} from "./messagePages";
import type { Message } from "../types";

const message = (n: number, extra: Partial<Message> = {}): Message => ({
  id: `m${n}`,
  chatId: "c",
  senderId: "u",
  content: `message ${n}`,
  type: "TEXT",
  status: "SENT",
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(),
  ...extra,
});
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => message(from + i));
const data = (
  ...pages: { messages: Message[]; nextCursor: string | null }[]
): MessagesInfiniteData => ({ pages, pageParams: pages.map(() => null) });
const contents = (value: MessagesInfiniteData | undefined) =>
  messagesInOrder(value).map((item) => item.id);

describe("message pages", () => {
  it("shows older pages above newer ones, and adds a new message at the end", () => {
    const loaded = data(
      { messages: range(3, 4), nextCursor: "m3" },
      { messages: range(1, 2), nextCursor: null },
    );
    expect(contents(upsertMessage(loaded, message(5)))).toEqual(["m1", "m2", "m3", "m4", "m5"]);
  });

  it("replaces a message being sent with the stored one, in any page", () => {
    const sending = message(4, { id: "local", clientMessageId: "x", status: "SENDING" });
    const loaded = data(
      { messages: [message(3), sending], nextCursor: null },
      { messages: range(1, 2), nextCursor: null },
    );
    const stored = message(4, { clientMessageId: "x" });
    expect(contents(upsertMessage(loaded, stored))).toEqual(["m1", "m2", "m3", "m4"]);
    expect(contents(upsertMessage(loaded, message(1)))).toHaveLength(4);
  });

  it("adds what was missed and keeps the older pages and their cursor", () => {
    const loaded = data(
      { messages: range(4, 6), nextCursor: "m4" },
      { messages: range(1, 3), nextCursor: "m1" },
    );
    const merged = mergeNewestPage(loaded, data({ messages: range(6, 8), nextCursor: "m6" }));
    expect(contents(merged)).toEqual(["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"]);
    expect(merged.pages.map((page) => page.nextCursor)).toEqual(["m4", "m1"]);
  });

  it("starts again from the newest page when the gap is too long to join", () => {
    const loaded = data({ messages: range(1, 3), nextCursor: null });
    const merged = mergeNewestPage(loaded, data({ messages: range(8, 9), nextCursor: "m8" }));
    expect(contents(merged)).toEqual(["m8", "m9"]);
    expect(merged.pages[0].nextCursor).toBe("m8");
  });

  it("keeps messages the server does not have yet, once", () => {
    const failed = message(3, { id: "a", clientMessageId: "a", status: "FAILED" });
    const stored = message(4, { id: "b", clientMessageId: "b", status: "SENDING" });
    const live = message(9);
    const loaded = data({ messages: [...range(1, 2), failed, stored, live], nextCursor: null });
    const fresh = data({
      messages: [...range(1, 2), message(5, { clientMessageId: "b" })],
      nextCursor: null,
    });
    expect(contents(mergeNewestPage(loaded, fresh))).toEqual(["m1", "m2", "m5", "a", "m9"]);
  });
});
