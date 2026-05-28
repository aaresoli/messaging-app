import { destroyAsset, uploadBuffer } from "../config/cloudinary.js";
import { logger } from "../config/logger.js";
import { prisma } from "../db/prisma.js";
import { AppError } from "../errors.js";
import { formatChat, formatMessage } from "./formatters.js";

const publicUserSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  avatar: true,
  about: true,
  isOnline: true,
  lastSeen: true,
};

const messageInclude = {
  sender: {
    select: publicUserSelect,
  },
};

const chatInclude = {
  members: {
    include: {
      user: {
        select: publicUserSelect,
      },
    },
  },
  messages: {
    take: 1,
    orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }],
    include: messageInclude,
  },
};

export const getDirectChatKey = (firstUserId: string, secondUserId: string) =>
  [firstUserId, secondUserId].sort().join(":");

export const assertChatMember = async (chatId: string, userId: string) => {
  const membership = await prisma.chatMember.findUnique({
    where: { chatId_userId: { chatId, userId } },
  });
  if (!membership)
    throw new AppError(
      403,
      "You are not a member of this chat",
      "NOT_CHAT_MEMBER",
    );
  return membership;
};

export const listChats = async (userId: string) => {
  const chats = await prisma.chat.findMany({
    where: {
      members: {
        some: { userId },
      },
    },
    orderBy: { lastMessageAt: "desc" },
    include: chatInclude,
  });

  return chats.map((chat) => formatChat(chat, userId));
};

export const startDirectChat = async (
  currentUserId: string,
  otherUserId: string,
) => {
  if (currentUserId === otherUserId) {
    throw new AppError(
      400,
      "You cannot start a chat with yourself",
      "INVALID_DIRECT_CHAT",
    );
  }

  const otherUser = await prisma.user.findUnique({
    where: { id: otherUserId },
    select: { id: true },
  });
  if (!otherUser) throw new AppError(404, "User not found", "USER_NOT_FOUND");

  const directKey = getDirectChatKey(currentUserId, otherUserId);
  const existing = await prisma.chat.findFirst({
    where: {
      OR: [
        { directKey },
        {
          isGroup: false,
          AND: [
            { members: { some: { userId: currentUserId } } },
            { members: { some: { userId: otherUserId } } },
          ],
        },
      ],
    },
    include: chatInclude,
  });

  if (existing) return formatChat(existing, currentUserId);

  const chat = await prisma.chat
    .create({
      data: {
        directKey,
        isGroup: false,
        members: {
          create: [
            { userId: currentUserId, role: "OWNER" },
            { userId: otherUserId, role: "MEMBER" },
          ],
        },
      },
      include: chatInclude,
    })
    .catch(async (error) => {
      const racedChat = await prisma.chat.findUnique({
        where: { directKey },
        include: chatInclude,
      });
      if (racedChat) return racedChat;
      throw error;
    });

  return formatChat(chat, currentUserId);
};

export const startGroupChat = async (
  currentUserId: string,
  name: string,
  memberIds: string[],
) => {
  const uniqueMemberIds = Array.from(new Set([currentUserId, ...memberIds]));

  const foundUsers = await prisma.user.findMany({
    where: { id: { in: uniqueMemberIds } },
    select: { id: true },
  });

  if (foundUsers.length !== uniqueMemberIds.length) {
    throw new AppError(
      400,
      "One or more selected users do not exist",
      "INVALID_GROUP_MEMBERS",
    );
  }

  const chat = await prisma.chat.create({
    data: {
      name,
      isGroup: true,
      members: {
        create: uniqueMemberIds.map((userId) => ({
          userId,
          role: userId === currentUserId ? "OWNER" : "MEMBER",
        })),
      },
    },
    include: chatInclude,
  });

  return formatChat(chat, currentUserId);
};

export const getMessages = async (
  userId: string,
  chatId: string,
  options: { cursor?: string; limit: number },
) => {
  await assertChatMember(chatId, userId);

  const messages = await prisma.message.findMany({
    where: { chatId },
    take: options.limit + 1,
    skip: options.cursor ? 1 : 0,
    cursor: options.cursor ? { id: options.cursor } : undefined,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: messageInclude,
  });

  const hasMore = messages.length > options.limit;
  const page = hasMore ? messages.slice(0, options.limit) : messages;
  const nextCursor = hasMore ? (page[page.length - 1]?.id ?? null) : null;

  return {
    messages: page.reverse().map(formatMessage),
    nextCursor,
  };
};

export const getChatMemberIds = async (chatId: string) => {
  const members = await prisma.chatMember.findMany({
    where: { chatId },
    select: { userId: true },
  });
  return members.map((member) => member.userId);
};

export const sendMessage = async (
  userId: string,
  chatId: string,
  input: {
    content?: string;
    type: "TEXT" | "IMAGE";
    clientMessageId?: string;
    file?: Express.Multer.File;
  },
) => {
  await assertChatMember(chatId, userId);

  if (input.type === "TEXT" && !input.content) {
    throw new AppError(400, "Message content is required", "CONTENT_REQUIRED");
  }

  if (input.clientMessageId) {
    const existing = await prisma.message.findUnique({
      where: {
        senderId_clientMessageId: {
          senderId: userId,
          clientMessageId: input.clientMessageId,
        },
      },
      include: messageInclude,
    });
    if (existing) return formatMessage(existing);
  }

  let media: {
    url: string;
    publicId: string;
    mimeType: string;
    size: number;
  } | null = null;

  if (input.type === "IMAGE") {
    if (!input.file)
      throw new AppError(400, "Image file is required", "FILE_REQUIRED");
    media = await uploadBuffer(input.file, "image_messages");
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      if (input.clientMessageId) {
        const existing = await tx.message.findUnique({
          where: {
            senderId_clientMessageId: {
              senderId: userId,
              clientMessageId: input.clientMessageId,
            },
          },
          include: messageInclude,
        });
        if (existing) return { message: existing, created: false };
      }

      const message = await tx.message.create({
        data: {
          chatId,
          senderId: userId,
          content:
            input.type === "IMAGE" ? (media?.url ?? "") : (input.content ?? ""),
          type: input.type,
          status: "SENT",
          clientMessageId: input.clientMessageId,
          mediaUrl: media?.url,
          mediaPublicId: media?.publicId,
          mediaMimeType: media?.mimeType,
          mediaSize: media?.size,
        },
        include: messageInclude,
      });

      await tx.chat.update({
        where: { id: chatId },
        data: { lastMessageAt: message.createdAt },
      });

      await tx.chatMember.updateMany({
        where: {
          chatId,
          userId: { not: userId },
        },
        data: {
          unreadCount: { increment: 1 },
        },
      });

      return { message, created: true };
    });

    if (!result.created && media?.publicId) {
      await Promise.resolve(destroyAsset(media.publicId)).catch((error) => {
        logger.warn(
          { error, publicId: media?.publicId },
          "Failed to clean up duplicate uploaded message media",
        );
      });
    }

    return formatMessage(result.message);
  } catch (error) {
    if (media?.publicId) {
      await Promise.resolve(destroyAsset(media.publicId)).catch(
        (cleanupError) => {
          logger.warn(
            { error: cleanupError, publicId: media?.publicId },
            "Failed to clean up uploaded message media",
          );
        },
      );
    }
    throw error;
  }
};

export const markChatRead = async (userId: string, chatId: string) => {
  await assertChatMember(chatId, userId);

  await prisma.chatMember.update({
    where: { chatId_userId: { chatId, userId } },
    data: {
      unreadCount: 0,
      lastReadAt: new Date(),
    },
  });
};
