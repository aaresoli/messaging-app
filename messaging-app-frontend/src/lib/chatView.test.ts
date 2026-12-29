import { describe, expect, it } from "vitest";
import type { Chat, Message, User } from "../types";
import { continuesGroup, dayLabel, startsDay } from "./days";
import { findIncoming, isMuted } from "./incoming";
import { findSwitcherItems } from "./switcher";

const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 5, day, hour, minute).toISOString();

const message = (id: string, senderId: string, createdAt: string): Message => ({
  id,
  senderId,
  createdAt,
  content: id,
  type: "TEXT",
  status: "SENT",
});

const chat = (id: string, last: Message | null, extra: Partial<Chat> = {}): Chat => ({
  id,
  name: id,
  isGroup: false,
  lastMessageAt: last?.createdAt ?? "",
  unreadCount: 0,
  memberIds: ["me"],
  lastMessage: last,
  ...extra,
});

describe("days", () => {
  const now = new Date(2026, 5, 15, 0, 5);

  it("names the day by the calendar, not by hours passed", () => {
    expect(dayLabel(at(15, 0, 1), now)).toBe("Today");
    expect(dayLabel(at(14, 23, 59), now)).toBe("Yesterday");
    expect(dayLabel(at(14, 0, 1), now)).toBe("Yesterday");
    expect(dayLabel(at(13, 23, 59), now)).toContain("13");
    expect(dayLabel(new Date(2024, 5, 13).toISOString(), now)).toContain("2024");
  });

  it("groups by sender, day and time", () => {
    const first = message("1", "a", at(14, 23, 58));
    expect(startsDay(undefined, first)).toBe(true);
    expect(continuesGroup(undefined, first)).toBe(false);
    expect(continuesGroup(first, message("2", "a", at(14, 23, 59)))).toBe(true);
    expect(continuesGroup(first, message("2", "b", at(14, 23, 59)))).toBe(false);
    expect(continuesGroup(first, message("2", "a", at(15, 0, 1)))).toBe(false);
    expect(continuesGroup(message("1", "a", at(14, 9)), message("2", "a", at(14, 9, 5)))).toBe(
      false,
    );
  });
});

describe("findIncoming", () => {
  const before = [chat("x", message("1", "a", at(14, 9))), chat("y", null)];
  const ids = (next: Chat[], previous: Chat[] | undefined = before) =>
    findIncoming(previous, next, "me").map((item) => item.message.id);

  it("finds a new message from someone else", () => {
    expect(ids([chat("x", message("2", "a", at(14, 10))), before[1]])).toEqual(["2"]);
    expect(ids([before[0], chat("y", message("3", "b", at(14, 8)))])).toEqual(["3"]);
  });

  it("ignores the first load, your own messages, edits and what a deletion brings back", () => {
    expect(findIncoming(undefined, before, "me")).toEqual([]);
    expect(ids([chat("x", message("2", "me", at(14, 10)))])).toEqual([]);
    expect(ids([chat("x", { ...message("1", "a", at(14, 9)), content: "edited" })])).toEqual([]);
    expect(ids([chat("x", message("0", "a", at(14, 8)))])).toEqual([]);
  });

  it("finds a chat someone just started, but not an old one coming back", () => {
    const started = chat("z", message("4", "c", at(14, 11)), { unreadCount: 1 });
    expect(ids([...before, started])).toEqual(["4"]);
    expect(
      ids([...before, chat("z", message("4", "c", at(1, 9)), { unreadCount: 1 })]),
    ).toEqual([]);
  });

  it("reads the muted flag strictly", () => {
    expect(isMuted(chat("x", null, { ext: { muted: true } }))).toBe(true);
    expect(isMuted(chat("x", null, { ext: { muted: "yes" } }))).toBe(false);
    expect(isMuted(chat("x", null))).toBe(false);
  });
});

describe("findSwitcherItems", () => {
  const user = (id: string, firstName: string, lastName: string): User => ({
    id,
    firstName,
    lastName,
  });
  const chats = [
    chat("c1", null, { name: "Product Room", isGroup: true, memberIds: ["me", "u1", "u2"] }),
    chat("c2", null, { name: "Zoë Park", memberIds: ["me", "u1"] }),
  ];
  const users = [user("me", "Me", "Self"), user("u1", "Zoë", "Park"), user("u2", "Pat", "Reed")];
  const names = (query: string) =>
    findSwitcherItems(query, chats, users, "me").map((item) => item.name);

  it("lists chats, then only people without a direct chat", () => {
    expect(names("")).toEqual(["Product Room", "Zoë Park", "Pat Reed"]);
  });

  it("puts the closest match first and ignores accents and case", () => {
    expect(names("ZOE")).toEqual(["Zoë Park"]);
    expect(names("pa")).toEqual(["Pat Reed", "Zoë Park"]);
    expect(names("nobody")).toEqual([]);
  });
});
