import type { Chat, Message, User, UsersMap } from "../types";

export const previewText = (message: Message | null) => {
  if (!message) return "No messages yet";
  if (message.ext?.deleted) return "Message deleted";
  if (message.type === "IMAGE") return "Sent an image";
  return message.content;
};

export const isChatMuted = (chat: Chat) => chat.ext?.muted === true;
export const isChatArchived = (chat: Chat) => chat.ext?.archived === true;

// Pinned chats come first and archived ones last.
const chatRank = (chat: Chat) => (chat.ext?.archived ? 2 : chat.ext?.pinned ? 0 : 1);

/** Puts a chat that just changed first among the chats of its kind. The rest keep their order. */
export const placeChatFirst = (others: Chat[], chat: Chat) => {
  const index = others.findIndex((other) => chatRank(other) >= chatRank(chat));
  const at = index === -1 ? others.length : index;
  return [...others.slice(0, at), chat, ...others.slice(at)];
};

/** A message from someone else brings an archived chat back, unless the chat is muted. */
export const extAfterMessage = (chat: Chat, message: Message, currentUserId: string) => {
  if (!isChatArchived(chat) || isChatMuted(chat)) return chat.ext;
  if (message.senderId === currentUserId || chat.lastMessage?.id === message.id) return chat.ext;
  return { ...chat.ext, archived: undefined };
};

export const sortChats = (chats: Chat[]) =>
  [...chats].sort((a, b) =>
    chatRank(a) - chatRank(b) ||
    (b.lastMessageAt > a.lastMessageAt
      ? 1
      : b.lastMessageAt < a.lastMessageAt
        ? -1
        : 0),
  );

export const resolveOtherMembers = (
  chat: Chat,
  userId: string,
  usersMap: UsersMap,
): User[] => {
  const result: User[] = [];
  for (const id of chat.memberIds) {
    if (id !== userId) {
      const u = usersMap[id];
      if (u) result.push(u);
    }
  }
  return result;
};
