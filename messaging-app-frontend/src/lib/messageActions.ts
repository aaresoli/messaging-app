import type { Chat, Message, MessageExt } from "../types";
import { apiFetch } from "./api";
import { onChatEvent, type ChatEventContext } from "./chatEvents";
import type { MessagesInfiniteData } from "./messagePages";

/** The server accepts only these. */
export const REACTION_EMOJI = ["👍", "❤️", "😂", "😮", "😢", "🙏"] as const;

/** What the composer is doing besides writing a new message. */
export type ComposerTarget = { mode: "reply" | "edit"; message: Message };

type QueryClient = ChatEventContext["queryClient"];

const isStored = (message: Message) =>
  message.status !== "SENDING" && message.status !== "FAILED";

/** A deleted message, or one the server does not have yet, has nothing to act on. */
export const canAct = (message: Message) => isStored(message) && !message.ext?.deleted;

export const canEdit = (message: Message, userId: string) =>
  canAct(message) && message.senderId === userId && message.type === "TEXT";

/**
 * What pressing Up edits: the user's newest text. While that one is still being sent there is
 * nothing to edit yet, and the one before it is not what was meant.
 */
export const newestEditable = (messages: Message[], userId: string): Message | undefined => {
  const newest = [...messages]
    .reverse()
    .find((item) => item.senderId === userId && item.type === "TEXT" && !item.ext?.deleted);
  return newest && canEdit(newest, userId) ? newest : undefined;
};

export const toReplyPreview = (message: Message): NonNullable<MessageExt["replyTo"]> => ({
  id: message.id,
  senderId: message.senderId,
  type: message.type,
  content: message.type === "TEXT" && !message.ext?.deleted ? message.content.slice(0, 200) : "",
  ...(message.ext?.deleted ? { deleted: true as const } : {}),
});

const applyTo = (message: Message, changed: Message): Message => {
  if (message.id === changed.id) {
    if ((message.ext?.revision ?? 0) > (changed.ext?.revision ?? 0)) return message;
    return { ...message, content: changed.content, media: changed.media ?? null, ext: changed.ext };
  }
  if (message.ext?.replyTo?.id === changed.id) {
    return { ...message, ext: { ...message.ext, replyTo: toReplyPreview(changed) } };
  }
  return message;
};

/** Updates a changed message wherever it is shown: the open chat, replies to it, and the chat list. */
export const applyMessageChange = (queryClient: QueryClient, chatId: string, changed: Message) => {
  // Search keeps a chat opened at an old message in "messageWindow". An entry that is not there stays so.
  for (const key of ["messages", "messageWindow"]) {
    queryClient.setQueryData<MessagesInfiniteData>(
      [key, chatId],
      (old) =>
        old && {
          ...old,
          pages: old.pages.map((page) => {
            const messages = page.messages.map((message) => applyTo(message, changed));
            return messages.some((message, index) => message !== page.messages[index])
              ? { ...page, messages }
              : page;
          }),
        },
    );
  }
  queryClient.setQueryData<Chat[]>(["chats"], (old) =>
    old?.map((chat) =>
      chat.id === chatId && chat.lastMessage
        ? { ...chat, lastMessage: applyTo(chat.lastMessage, changed) }
        : chat,
    ),
  );
};

onChatEvent("message:changed", (event, { queryClient }) =>
  applyMessageChange(queryClient, event.chatId, event.data as Message),
);

const request = async (
  queryClient: QueryClient,
  chatId: string,
  path: string,
  method: string,
  body?: object,
) => {
  const { message } = await apiFetch<{ message: Message }>(
    `/api/chats/${chatId}/messages/${path}`,
    { method, body },
  );
  applyMessageChange(queryClient, chatId, message);
};

export const editMessage = (
  queryClient: QueryClient,
  chatId: string,
  messageId: string,
  content: string,
) => request(queryClient, chatId, messageId, "PATCH", { content });

export const deleteMessage = (queryClient: QueryClient, chatId: string, messageId: string) =>
  request(queryClient, chatId, messageId, "DELETE");

export const setReaction = (
  queryClient: QueryClient,
  chatId: string,
  messageId: string,
  emoji: string,
  active: boolean,
) => request(queryClient, chatId, `${messageId}/reactions`, "PUT", { emoji, active });
