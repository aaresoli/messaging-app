import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chat } from "../../types";
import { MessageAlerts } from "./MessageAlerts";

const shown: Array<{ title: string; body?: string; onclick?: () => void; close: () => void }> = [];
class FakeNotification {
  static permission = "granted";
  onclick?: () => void;
  body?: string;
  close = vi.fn();
  constructor(
    public title: string,
    options: { body: string },
  ) {
    this.body = options.body;
    shown.push(this);
  }
}

const chat = (id: string, messageId: string, extra: Partial<Chat> = {}, senderId = "you"): Chat => ({
  id,
  name: `Chat ${id}`,
  isGroup: false,
  lastMessageAt: `2026-06-14T09:0${messageId}:00.000Z`,
  unreadCount: 0,
  memberIds: ["me", "you"],
  lastMessage: {
    id: messageId,
    senderId,
    content: `text ${messageId}`,
    type: "TEXT",
    status: "SENT",
    createdAt: `2026-06-14T09:0${messageId}:00.000Z`,
  },
  ...extra,
});
const users = { you: { id: "you", firstName: "Jamie", lastName: "Cox" } };
const onOpenChat = vi.fn();
const alerts = (chats: Chat[]) => (
  <MessageAlerts
    chats={chats}
    usersMap={users}
    currentUserId="me"
    openChatId="a"
    onOpenChat={onOpenChat}
  />
);
const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
};

describe("MessageAlerts", () => {
  beforeEach(() => {
    shown.length = 0;
    vi.stubGlobal("Notification", FakeNotification);
    localStorage.setItem("notifications", "on");
  });
  afterEach(() => {
    setHidden(false);
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("speaks for the open chat and notifies for another one", () => {
    const view = render(alerts([chat("a", "1"), chat("b", "1")]));
    expect(shown).toHaveLength(0);
    view.rerender(alerts([chat("a", "2"), chat("b", "1")]));
    expect(screen.getByText("Jamie Cox: text 2")).toBeInTheDocument();
    expect(shown).toHaveLength(0);

    view.rerender(alerts([chat("a", "2"), chat("b", "3", { isGroup: true, unreadCount: 2 })]));
    expect(shown[0]).toMatchObject({ title: "Chat b", body: "Jamie Cox: text 3" });
    expect(document.title).toBe("(2) Relay");
    shown[0].onclick?.();
    expect(onOpenChat).toHaveBeenCalledWith("b");
  });

  it("notifies and counts for the open chat while the tab is hidden", () => {
    const view = render(alerts([chat("a", "1")]));
    setHidden(true);
    view.rerender(alerts([chat("a", "2")]));
    expect(shown).toHaveLength(1);
    expect(document.title).toBe("(1) Relay");
    setHidden(false);
    expect(document.title).toBe("Relay");
  });

  it("stays quiet for muted chats, your own messages, and when turned off", () => {
    const view = render(alerts([chat("b", "1")]));
    view.rerender(alerts([chat("b", "2", { ext: { muted: true } })]));
    view.rerender(alerts([chat("b", "3", {}, "me")]));
    localStorage.removeItem("notifications");
    view.rerender(alerts([chat("b", "4")]));
    expect(shown).toHaveLength(0);
  });
});
