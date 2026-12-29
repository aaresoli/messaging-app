import { describe, expect, it } from "vitest";
import type { Message } from "../types";
import { joinWindow } from "./messageWindow";

const range = (from: number, to: number): Message[] =>
  Array.from({ length: to - from + 1 }, (_, i) => ({
    id: `m${from + i}`,
    senderId: "u",
    content: "",
    type: "TEXT",
    status: "SENT",
    createdAt: new Date(from + i).toISOString(),
  }));
const ids = (messages: Message[]) => messages.map((message) => message.id);

describe("joining a window to the latest messages", () => {
  it("shows the latest messages when there is no window", () => {
    const latest = range(5, 9);
    const joined = joinWindow([], latest);
    expect(joined.messages).toBe(latest);
    expect(joined).toMatchObject({ reachesLatest: true, startsInWindow: false });
  });

  it("leaves live messages out while there is a gap", () => {
    const joined = joinWindow(range(1, 3), range(8, 10));
    expect(ids(joined.messages)).toEqual(["m1", "m2", "m3"]);
    expect(joined).toMatchObject({ reachesLatest: false, startsInWindow: true });
  });

  it("joins the two once they meet, with the live copy of a shared message", () => {
    const latest = range(3, 6);
    const joined = joinWindow(range(1, 4), latest);
    expect(ids(joined.messages)).toEqual(["m1", "m2", "m3", "m4", "m5", "m6"]);
    expect(joined.messages[2]).toBe(latest[0]);
    expect(joined).toMatchObject({ reachesLatest: true, startsInWindow: true });
  });

  it("adds nothing when the window is already part of the latest messages", () => {
    const latest = range(1, 9);
    const joined = joinWindow(range(4, 6), latest);
    expect(joined.messages).toBe(latest);
    expect(joined.startsInWindow).toBe(false);
  });
});
