import { describe, expect, it } from "vitest";
import type { Chat, Message } from "../types";
import { applyChatEvent } from "./chatEvents";
import { previewText } from "./chats";
import { applyMessageChange, canAct, canEdit, newestEditable, toReplyPreview } from "./messageActions";
import { mergeNewestPage, messagesInOrder, upsertMessage, type MessagesInfiniteData } from "./messagePages";
import { QueryClient } from "./query";

const message = (id: string, extra: Partial<Message> = {}): Message => ({
  id,
  senderId: "u",
  content: `text ${id}`,
  type: "TEXT",
  status: "SENT",
  createdAt: `2026-01-01T00:00:0${id.slice(1)}.000Z`,
  ...extra,
});
const data = (...messages: Message[]): MessagesInfiniteData => ({
  pages: [{ messages, nextCursor: null }],
  pageParams: [null],
});

const setup = () => {
  const client = new QueryClient();
  const reply = message("m2", { ext: { replyTo: toReplyPreview(message("m1")) } });
  client.setQueryData(["messages", "c"], data(message("m1", { clientMessageId: "x" }), reply));
  client.setQueryData<Partial<Chat>[]>(["chats"], [{ id: "c", lastMessage: message("m1") }]);
  return {
    client,
    shown: () => messagesInOrder(client.getQueryData<MessagesInfiniteData>(["messages", "c"])),
    last: () => client.getQueryData<Chat[]>(["chats"])![0].lastMessage!,
  };
};
const removed = message("m1", { content: "", ext: { revision: 2, deleted: true } });

describe("a changed message", () => {
  it("is updated in the chat, in replies to it and in the chat list", () => {
    const { client, shown, last } = setup();
    applyChatEvent(
      { type: "message:changed", chatId: "c", data: removed },
      { queryClient: client, currentUserId: "me" },
    );
    expect(shown()[0]).toMatchObject({ content: "", clientMessageId: "x", ext: { deleted: true } });
    expect(shown()[1].ext?.replyTo).toMatchObject({ id: "m1", content: "", deleted: true });
    expect(previewText(last())).toBe("Message deleted");
  });

  it("is never undone by an older copy, live or fetched", () => {
    const { client, shown } = setup();
    applyMessageChange(client, "c", removed);
    applyMessageChange(client, "c", message("m1", { ext: { revision: 1, edited: true } }));
    expect(shown()[0].content).toBe("");

    const current = client.getQueryData<MessagesInfiniteData>(["messages", "c"])!;
    expect(messagesInOrder(upsertMessage(current, message("m1")))[0].ext?.deleted).toBe(true);
    const merged = mergeNewestPage(current, data(message("m1"), message("m2")));
    expect(messagesInOrder(merged)[0].ext?.deleted).toBe(true);
  });

  it("is also updated in the window search opens, which is never created or added to", () => {
    const { client } = setup();
    applyMessageChange(client, "c", removed);
    expect(client.getQueryData(["messageWindow", "c"])).toBeUndefined();

    client.setQueryData(["messageWindow", "c"], data(message("m1"), message("m3")));
    applyMessageChange(client, "c", removed);
    applyMessageChange(client, "c", message("m2", { ext: { revision: 1 } }));
    const shown = messagesInOrder(client.getQueryData<MessagesInfiniteData>(["messageWindow", "c"]));
    expect(shown.map((item) => [item.id, item.content])).toEqual([["m1", ""], ["m3", "text m3"]]);
  });

  it("that is not loaded is not added", () => {
    const { client, shown } = setup();
    applyMessageChange(client, "c", message("m9", { ext: { revision: 1 } }));
    expect(shown()).toHaveLength(2);
  });
});

it("only stored messages have actions, and only your own text can be edited", () => {
  expect(canAct(message("m1", { status: "SENDING" }))).toBe(false);
  expect(canAct(removed)).toBe(false);
  expect(canEdit(message("m1"), "u")).toBe(true);
  expect(canEdit(message("m1"), "someone")).toBe(false);
  expect(canEdit(message("m1", { type: "IMAGE" }), "u")).toBe(false);
});

it("a reply preview never holds an image address", () => {
  expect(toReplyPreview(message("m1", { type: "IMAGE", content: "https://img" })).content).toBe("");
});

it("edits the newest message with Up, never an older one while that is being sent", () => {
  const sent = [message("m1"), message("m2"), message("m3", { ext: { deleted: true } })];
  expect(newestEditable(sent, "u")?.id).toBe("m2");
  expect(newestEditable([...sent, message("m4", { status: "SENDING" })], "u")).toBeUndefined();
  expect(newestEditable([...sent, message("m4", { senderId: "someone" })], "u")?.id).toBe("m2");
});
