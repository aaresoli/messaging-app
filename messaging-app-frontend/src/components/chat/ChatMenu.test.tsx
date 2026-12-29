import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "../../lib/query";
import type { Chat, ChatExt } from "../../types";
import { ChatRow } from "./ChatRow";

const updateChatSettings = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../lib/groups", () => ({ updateChatSettings }));

const show = (ext?: ChatExt, unreadCount = 0) => {
  const chat: Chat = {
    id: "c1",
    name: "Team",
    isGroup: true,
    lastMessageAt: new Date().toISOString(),
    unreadCount,
    memberIds: [],
    lastMessage: null,
    ext,
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatRow chat={chat} currentUserId="me" usersMap={{}} active={false} onSelect={() => undefined} />
    </QueryClientProvider>,
  );
  return screen.getByRole("button", { name: "Options for Team" });
};

describe("the menu on a chat row", () => {
  afterEach(() => {
    cleanup();
    updateChatSettings.mockClear();
  });

  it("works from the keyboard", async () => {
    const button = show({ pinned: true });
    fireEvent.click(button);
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Unpin" }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Archive" }));
    await act(async () => fireEvent.click(document.activeElement!));
    expect(updateChatSettings).toHaveBeenCalledWith(expect.anything(), "c1", { archived: true });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("closes with Escape and with a press elsewhere", () => {
    const button = show();
    fireEvent.contextMenu(button);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(button);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("says so when a change was not saved", async () => {
    updateChatSettings.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(show());
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Mute" })));
    expect(screen.getByRole("alert").textContent).toContain("Not saved");
  });

  it("shows no loud badge on a muted chat", () => {
    show({ muted: true }, 3);
    expect(screen.getByText("3").className).not.toContain("bg-coral");
    cleanup();
    show(undefined, 3);
    expect(screen.getByText("3").className).toContain("bg-coral");
  });
});
