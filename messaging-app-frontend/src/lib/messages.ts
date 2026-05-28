import type { Message, User } from "../types";

export const TYPING_EMIT_INTERVAL_MS = 1500;

export const shouldEmitTyping = (
  lastSentAt: number | undefined,
  now = Date.now(),
  intervalMs = TYPING_EMIT_INTERVAL_MS,
) => !lastSentAt || now - lastSentAt >= intervalMs;

export const createOptimisticMessage = ({
  chatId,
  currentUser,
  clientMessageId,
  draft,
  image,
  imageUrl,
  now = new Date(),
}: {
  chatId: string;
  currentUser: User;
  clientMessageId: string;
  draft: string;
  image?: File | null;
  imageUrl?: string | null;
  now?: Date;
}): Message => ({
  id: clientMessageId,
  chatId,
  senderId: currentUser.id,
  content: image ? (imageUrl ?? "") : draft.trim(),
  type: image ? "IMAGE" : "TEXT",
  status: "SENDING",
  clientMessageId,
  createdAt: now.toISOString(),
  sender: currentUser,
  media:
    image && imageUrl
      ? { url: imageUrl, mimeType: image.type, size: image.size }
      : null,
});

export const getMessageStatusLabel = (message: Message, readAt?: string) => {
  if (message.status === "FAILED") return "failed";
  if (message.status === "SENDING") return "sending";
  if (!readAt) return "";

  const readTime = new Date(readAt).getTime();
  const messageTime = new Date(message.createdAt).getTime();
  if (Number.isNaN(readTime) || Number.isNaN(messageTime)) return "";

  return readTime >= messageTime ? "read" : "";
};
