import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadDraft } from "../../lib/drafts";
import type { ComposerTarget } from "../../lib/messageActions";
import { QueryClient, QueryClientProvider } from "../../lib/query";
import { MessageComposer } from "./MessageComposer";

const socket = vi.hoisted(() => ({
  startTyping: vi.fn(),
  stopTyping: vi.fn(),
  sendTextMessage: vi.fn(),
}));
vi.mock("../../contexts/SocketProvider", () => ({ useSocketActions: () => socket }));

const client = new QueryClient();
const user = { id: "me", firstName: "Alex", lastName: "Reed" };
const onEditLast = vi.fn();
const composer = (chatId = "chat", target: ComposerTarget | null = null) => (
  <QueryClientProvider client={client}>
    <MessageComposer
      key={chatId}
      chatId={chatId}
      currentUser={user}
      onMessageSent={vi.fn()}
      target={target}
      targetAuthor="You"
      onTargetDone={vi.fn()}
      onEditLast={onEditLast}
    />
  </QueryClientProvider>
);
const show = (chatId = "chat") => render(composer(chatId));
const box = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const png = new File(["x"], "photo.png", { type: "image/png" });

describe("MessageComposer", () => {
  beforeEach(() => {
    localStorage.clear();
    socket.sendTextMessage.mockReset().mockResolvedValue({
      id: "1",
      createdAt: "2026-06-14T09:00:00.000Z",
      status: "SENT",
    });
  });

  it("sends on Enter and clears the box and draft", async () => {
    show();
    type("  hello  ");
    fireEvent.keyDown(box(), { key: "Enter" });
    await waitFor(() => expect(socket.sendTextMessage).toHaveBeenCalledOnce());
    expect(socket.sendTextMessage.mock.calls[0][0]).toMatchObject({ content: "hello" });
    expect(box().value).toBe("");
    expect(loadDraft("me", "chat")).toBe("");
  });

  it("keeps the saved draft while another message is edited", () => {
    const { rerender } = show();
    type("half a thought");
    const message = {
      id: "m1",
      senderId: "me",
      content: "first version",
      type: "TEXT" as const,
      status: "SENT" as const,
      createdAt: "2026-06-14T09:00:00.000Z",
    };
    rerender(composer("chat", { mode: "edit", message }));
    expect(box().value).toBe("first version");
    type("second version");
    expect(loadDraft("me", "chat")).toBe("half a thought");
    rerender(composer());
    expect(box().value).toBe("half a thought");
  });

  it("edits the last message on Up only when the box is empty", () => {
    show();
    fireEvent.keyDown(box(), { key: "ArrowUp" });
    expect(onEditLast).toHaveBeenCalledOnce();
    type("text");
    fireEvent.keyDown(box(), { key: "ArrowUp" });
    expect(onEditLast).toHaveBeenCalledOnce();
  });

  it("does not send on Shift+Enter, while composing, or when there is only space", () => {
    show();
    type("こんにちは");
    expect(fireEvent.keyDown(box(), { key: "Enter", shiftKey: true })).toBe(true);
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(box(), { key: "Enter", keyCode: 229 });
    type("   ");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(socket.sendTextMessage).not.toHaveBeenCalled();
  });

  it("does not send more than the server accepts", () => {
    show();
    type("a".repeat(4001));
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(socket.sendTextMessage).not.toHaveBeenCalled();
    expect(screen.getByText("1 characters too long")).toBeInTheDocument();
  });

  it("keeps a draft for each chat", () => {
    const first = show("a");
    type("for a");
    first.unmount();
    const second = show("b");
    expect(box().value).toBe("");
    second.unmount();
    show("a");
    expect(box().value).toBe("for a");
  });

  it("retries a failed message with the same id", async () => {
    socket.sendTextMessage.mockRejectedValueOnce(new Error("Not sent"));
    show();
    type("hello");
    fireEvent.keyDown(box(), { key: "Enter" });
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByText("Not sent")).toBeNull());
    const [first, second] = socket.sendTextMessage.mock.calls;
    expect(second[0]).toEqual(first[0]);
  });

  it("takes a pasted or dropped image, and says why a file is refused", async () => {
    show();
    type("later");
    fireEvent.paste(box(), { clipboardData: { files: [png], getData: () => "" } });
    expect(await screen.findByAltText("The image to send")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Remove image" }));
    expect(box().value).toBe("later");

    const drop = new Event("drop", { cancelable: true });
    Object.assign(drop, {
      dataTransfer: { types: ["Files"], files: [new File(["x"], "a.pdf", { type: "application/pdf" })] },
    });
    fireEvent(window, drop);
    expect(screen.getByRole("alert")).toHaveTextContent("Only images can be sent");
    expect(drop.defaultPrevented).toBe(true);
  });
});
