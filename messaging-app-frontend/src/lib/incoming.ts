import type { Chat, Message } from "../types";

export type Incoming = { chat: Chat; message: Message };

/** Finds messages from other people that arrived between two versions of the chat list. */
export const findIncoming = (
  previous: Chat[] | undefined,
  current: Chat[],
  currentUserId: string,
): Incoming[] => {
  if (!previous || previous === current) return [];
  const before = new Map(previous.map((chat) => [chat.id, chat]));
  const newest = previous.reduce(
    (latest, chat) => (chat.lastMessageAt > latest ? chat.lastMessageAt : latest),
    "",
  );
  return current.flatMap((chat) => {
    const message = chat.lastMessage;
    if (!message || message.senderId === currentUserId) return [];
    const old = before.get(chat.id);
    // Deleting a message brings back an older one, which is not news.
    const isNew = old
      ? message.id !== old.lastMessage?.id &&
        message.createdAt >= (old.lastMessage?.createdAt ?? "")
      : chat.unreadCount > 0 && message.createdAt > newest;
    return isNew ? [{ chat, message }] : [];
  });
};

export const isMuted = (chat: Chat) => chat.ext?.muted === true;
