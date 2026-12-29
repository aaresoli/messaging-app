import type { Chat, Message, User, UsersMap } from "../types";

export const previewText = (message: Message | null) => {
  if (!message) return "No messages yet";
  if (message.ext?.deleted) return "Message deleted";
  if (message.type === "IMAGE") return "Sent an image";
  return message.content;
};

export const sortChats = (chats: Chat[]) =>
  [...chats].sort((a, b) =>
    b.lastMessageAt > a.lastMessageAt
      ? 1
      : b.lastMessageAt < a.lastMessageAt
        ? -1
        : 0,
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
