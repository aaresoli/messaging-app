import { destroyAsset } from "../config/cloudinary.js";
import { logger } from "../config/logger.js";
import { prisma } from "../db/prisma.js";
import { AppError } from "../errors.js";
import type { Prisma } from "../generated/prisma/client.js";
import { invalidateChatMembers } from "./cache.js";
import { chatSettingsExt, formatSlimUser, type ChatSettings } from "./formatters.js";

export const MAX_GROUP_MEMBERS = 50;

type Tx = Prisma.TransactionClient;
type Role = "OWNER" | "MEMBER";

/** What everyone in a group sees after a change. Members are in the order they joined. */
export type GroupState = {
  name: string | null;
  members: Array<{ userId: string; role: Role }>;
  users: Record<string, unknown>;
};

export type GroupChange = {
  /** Null when the last member left and the group is gone. */
  group: GroupState | null;
  addedIds: string[];
  removedIds: string[];
};

const readGroup = async (tx: Tx, chatId: string): Promise<GroupState> => {
  const chat = await tx.chat.findUniqueOrThrow({
    where: { id: chatId },
    select: {
      name: true,
      members: {
        orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
        select: {
          userId: true,
          role: true,
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              avatar: true,
              isOnline: true,
              lastSeen: true,
            },
          },
        },
      },
    },
  });
  return {
    name: chat.name,
    members: chat.members.map(({ userId, role }) => ({ userId, role })),
    users: Object.fromEntries(chat.members.map(({ user }) => [user.id, formatSlimUser(user)])),
  };
};

/** The caller's role, or an error if they are not in the chat or it is a direct chat. */
const requireGroupRole = async (tx: Tx, chatId: string, userId: string): Promise<Role> => {
  const membership = await tx.chatMember.findUnique({
    where: { chatId_userId: { chatId, userId } },
    select: { role: true, chat: { select: { isGroup: true } } },
  });
  if (!membership) {
    throw new AppError(403, "You are not a member of this chat", "NOT_CHAT_MEMBER");
  }
  if (!membership.chat.isGroup) {
    throw new AppError(400, "This is not a group", "NOT_A_GROUP");
  }
  return membership.role;
};

/**
 * Runs one change to a group while holding a lock on its chat row. Changes to the same group happen one
 * after another, and each one sees the roles the one before it left.
 */
const changeGroup = async <T extends { addedIds?: string[]; removedIds?: string[]; deleted?: boolean } | void>(
  chatId: string,
  userId: string,
  access: "owner" | "member",
  change: (tx: Tx, role: Role) => Promise<T>,
): Promise<GroupChange> => {
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Chat" WHERE id = ${chatId} FOR UPDATE`;
    const role = await requireGroupRole(tx, chatId, userId);
    if (access === "owner" && role !== "OWNER") {
      throw new AppError(403, "Only the group owner can do this", "NOT_CHAT_OWNER");
    }
    const { addedIds = [], removedIds = [], deleted = false } = (await change(tx, role)) ?? {};
    return { group: deleted ? null : await readGroup(tx, chatId), addedIds, removedIds };
  });
  if (result.addedIds.length > 0 || result.removedIds.length > 0) invalidateChatMembers(chatId);
  return result;
};

const memberNotFound = () =>
  new AppError(404, "This person is not in the group", "MEMBER_NOT_FOUND");

export const getGroup = async (userId: string, chatId: string) => {
  await requireGroupRole(prisma, chatId, userId);
  return readGroup(prisma, chatId);
};

export const renameGroup = (userId: string, chatId: string, name: string) =>
  changeGroup(chatId, userId, "owner", async (tx) => {
    await tx.chat.update({ where: { id: chatId }, data: { name } });
  });

export const addGroupMembers = (userId: string, chatId: string, memberIds: string[]) =>
  changeGroup(chatId, userId, "owner", async (tx) => {
    const current = await tx.chatMember.findMany({ where: { chatId }, select: { userId: true } });
    const currentIds = new Set(current.map((member) => member.userId));
    const addedIds = Array.from(new Set(memberIds)).filter((id) => !currentIds.has(id));
    if (currentIds.size + addedIds.length > MAX_GROUP_MEMBERS) {
      throw new AppError(
        400,
        `A group can have up to ${MAX_GROUP_MEMBERS} people`,
        "GROUP_TOO_LARGE",
      );
    }
    if ((await tx.user.count({ where: { id: { in: addedIds } } })) !== addedIds.length) {
      throw new AppError(400, "One or more selected users do not exist", "INVALID_GROUP_MEMBERS");
    }
    await tx.chatMember.createMany({ data: addedIds.map((id) => ({ chatId, userId: id })) });
    return { addedIds };
  });

export const removeGroupMember = (userId: string, chatId: string, memberId: string) =>
  changeGroup(chatId, userId, "owner", async (tx) => {
    if (memberId === userId) {
      throw new AppError(400, "To go, leave the group instead", "CANNOT_REMOVE_SELF");
    }
    const { count } = await tx.chatMember.deleteMany({ where: { chatId, userId: memberId } });
    if (count === 0) throw memberNotFound();
    return { removedIds: [memberId] };
  });

export const transferGroup = (userId: string, chatId: string, newOwnerId: string) =>
  changeGroup(chatId, userId, "owner", async (tx) => {
    if (newOwnerId === userId) return;
    const { count } = await tx.chatMember.updateMany({
      where: { chatId, userId: newOwnerId },
      data: { role: "OWNER" },
    });
    if (count === 0) throw memberNotFound();
    await tx.chatMember.update({
      where: { chatId_userId: { chatId, userId } },
      data: { role: "MEMBER" },
    });
  });

export const leaveGroup = async (userId: string, chatId: string) => {
  let mediaIds: string[] = [];
  const result = await changeGroup(chatId, userId, "member", async (tx, role) => {
    await tx.chatMember.delete({ where: { chatId_userId: { chatId, userId } } });
    const next = await tx.chatMember.findFirst({
      where: { chatId },
      orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
      select: { id: true },
    });
    if (!next) {
      const media = await tx.message.findMany({
        where: { chatId, mediaPublicId: { not: null } },
        select: { mediaPublicId: true },
      });
      mediaIds = media.flatMap(({ mediaPublicId }) => mediaPublicId ?? []);
      await tx.chat.delete({ where: { id: chatId } });
      return { removedIds: [userId], deleted: true };
    }
    if (role === "OWNER") {
      await tx.chatMember.update({ where: { id: next.id }, data: { role: "OWNER" } });
    }
    return { removedIds: [userId] };
  });
  if (mediaIds.length > 0) void removeMedia(chatId, mediaIds);
  return result;
};

/** The group is already gone, so a photo that cannot be deleted is only logged. */
const removeMedia = async (chatId: string, publicIds: string[]) => {
  for (const publicId of publicIds) {
    try {
      await destroyAsset(publicId);
    } catch (error) {
      logger.warn({ error, chatId, publicId }, "Failed to delete media of a deleted group");
    }
  }
};

/** Changes one person's own settings for any chat. Archiving unpins, and pinning unarchives. */
export const updateChatSettings = async (
  userId: string,
  chatId: string,
  input: ChatSettings,
) => {
  const data = { ...input };
  if (input.archived) data.pinned = false;
  else if (input.pinned) data.archived = false;

  const [updated] = await prisma.chatMember.updateManyAndReturn({
    where: { chatId, userId },
    data,
    select: { pinned: true, muted: true, archived: true },
  });
  if (!updated) {
    throw new AppError(403, "You are not a member of this chat", "NOT_CHAT_MEMBER");
  }
  return chatSettingsExt(updated);
};
