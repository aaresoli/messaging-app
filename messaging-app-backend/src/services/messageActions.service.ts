import { destroyAsset } from "../config/cloudinary.js";
import { logger } from "../config/logger.js";
import { prisma } from "../db/prisma.js";
import { AppError } from "../errors.js";
import type { Prisma } from "../generated/prisma/client.js";
import { formatMessage, type FormattedMessage } from "./formatters.js";
import { messageExtInclude } from "./messageExt.js";

export const REACTION_EMOJI = ["👍", "❤️", "😂", "😮", "😢", "🙏"] as const;

/** Same answer whether the message is missing or in another chat, so nothing about it leaks. */
export const assertReplyTarget = async (chatId: string, replyToId: string) => {
  const target = await prisma.message.findFirst({
    where: { id: replyToId, chatId },
    select: { id: true },
  });
  if (!target) throw new AppError(400, "The message you are replying to is not in this chat", "REPLY_NOT_FOUND");
};

type StoredMessage = Prisma.MessageGetPayload<object>;

type ActionResult = {
  message: FormattedMessage;
  memberIds: string[];
  /** False when the request asked for what was already true, so there is nothing to announce. */
  changed: boolean;
};

/**
 * Runs one change to a message. The row stays locked until it is done, so changes made at the same moment
 * happen one after another and each gets its own revision. Membership is read from the database, not the
 * cache, so someone who just left cannot act.
 */
const changeMessage = (
  userId: string,
  chatId: string,
  messageId: string,
  change: (tx: Prisma.TransactionClient, message: StoredMessage) => Promise<Prisma.MessageUpdateInput | null>,
): Promise<ActionResult> =>
  prisma.$transaction(async (tx) => {
    const members = await tx.chatMember.findMany({ where: { chatId }, select: { userId: true } });
    const memberIds = members.map((member) => member.userId);
    if (!memberIds.includes(userId)) {
      throw new AppError(403, "You are not a member of this chat", "NOT_CHAT_MEMBER");
    }

    await tx.$queryRaw`SELECT 1 FROM "Message" WHERE id = ${messageId} AND "chatId" = ${chatId} FOR UPDATE`;
    const message = await tx.message.findFirst({ where: { id: messageId, chatId } });
    if (!message) throw new AppError(404, "Message not found", "MESSAGE_NOT_FOUND");

    const data = await change(tx, message);
    const include = messageExtInclude;
    const updated = data
      ? await tx.message.update({
          where: { id: messageId },
          data: { ...data, revision: { increment: 1 } },
          include,
        })
      : await tx.message.findUniqueOrThrow({ where: { id: messageId }, include });

    return {
      message: formatMessage(updated, { includeChatId: true, includeSender: false }),
      memberIds,
      changed: data !== null,
    };
  });

const assertOwn = (message: StoredMessage, userId: string) => {
  if (message.senderId !== userId) {
    throw new AppError(403, "You can only change your own messages", "NOT_MESSAGE_SENDER");
  }
};

const assertNotDeleted = (message: StoredMessage) => {
  if (message.deletedAt) throw new AppError(409, "This message was deleted", "MESSAGE_DELETED");
};

export const editMessage = (userId: string, chatId: string, messageId: string, content: string) =>
  changeMessage(userId, chatId, messageId, async (_tx, message) => {
    assertOwn(message, userId);
    assertNotDeleted(message);
    if (message.type !== "TEXT") {
      throw new AppError(400, "Only text messages can be edited", "NOT_TEXT_MESSAGE");
    }
    return message.content === content ? null : { content, editedAt: new Date() };
  });

/** Empties the row instead of hiding it, so no query, now or later, can return what it said. */
export const deleteMessage = async (userId: string, chatId: string, messageId: string) => {
  let publicId: string | null = null;
  const result = await changeMessage(userId, chatId, messageId, async (tx, message) => {
    assertOwn(message, userId);
    publicId = message.mediaPublicId;
    if (message.deletedAt) return null;
    await tx.messageReaction.deleteMany({ where: { messageId } });
    return {
      content: "",
      mediaUrl: null,
      mediaMimeType: null,
      mediaSize: null,
      deletedAt: new Date(),
    };
  });

  // The public ID stays until the image is really gone, so deleting again tries again.
  if (publicId) {
    try {
      await destroyAsset(publicId);
      await prisma.message.update({ where: { id: messageId }, data: { mediaPublicId: null } });
    } catch (error) {
      logger.warn({ error, publicId }, "Failed to remove the image of a deleted message");
    }
  }
  return result;
};

export const setReaction = (
  userId: string,
  chatId: string,
  messageId: string,
  emoji: string,
  active: boolean,
) =>
  changeMessage(userId, chatId, messageId, async (tx, message) => {
    assertNotDeleted(message);
    const { count } = active
      ? await tx.messageReaction.createMany({
          data: [{ messageId, userId, emoji }],
          skipDuplicates: true,
        })
      : await tx.messageReaction.deleteMany({ where: { messageId, userId, emoji } });
    return count > 0 ? {} : null;
  });
