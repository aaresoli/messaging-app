import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { Message } from "../../types";
import { MessageActions } from "./MessageActions";

const message: Message = {
  id: "m1",
  senderId: "u",
  content: "hi",
  type: "TEXT",
  status: "SENT",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const setup = () => {
  const handlers = { onReply: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn(), onReact: vi.fn(), onJump: vi.fn() };
  render(<MessageActions message={message} mine editable reacted={["👍"]} handlers={handlers} />);
  const trigger = screen.getByRole("button", { name: "Message actions" });
  fireEvent.click(trigger);
  return { handlers, trigger };
};
const key = (name: string) => fireEvent.keyDown(document.activeElement!, { key: name });

it("works from the keyboard and gives focus back on Escape", () => {
  const { trigger } = setup();
  expect(document.activeElement).toBe(screen.getByRole("menuitemcheckbox", { name: "React with 👍" }));
  key("ArrowDown");
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Reply" }));
  key("ArrowUp");
  key("ArrowUp");
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Delete" }));
  key("Escape");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("asks before deleting, and takes back a reaction you already gave", () => {
  const { handlers, trigger } = setup();
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  expect(handlers.onDelete).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("menuitem", { name: /Confirm/ }));
  expect(handlers.onDelete).toHaveBeenCalledWith(message);

  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "React with 👍" }));
  expect(handlers.onReact).toHaveBeenCalledWith(message, "👍", false);
});
