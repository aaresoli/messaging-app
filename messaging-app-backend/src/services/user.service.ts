import type pg from "pg";
import { destroyAsset, uploadBuffer } from "../config/cloudinary.js";
import { prisma } from "../db/prisma.js";
import { AppError } from "../errors.js";
import { invalidateUserProfile, userProfileCache } from "./cache.js";
import { formatListUser, formatUser, type UserLike } from "./formatters.js";

const getPool = () => (prisma as unknown as { $pool?: pg.Pool }).$pool;

export const listUsers = async (currentUserId: string) => {
  const pool = getPool();
  if (pool) {
    const { rows } = await pool.query<UserLike>(
      `SELECT id, "firstName", "lastName", avatar, about, "isOnline", "lastSeen"
       FROM "User"
       WHERE id <> $1
       ORDER BY "firstName" ASC, "lastName" ASC`,
      [currentUserId],
    );
    return rows.map(formatListUser);
  }

  const users = await prisma.user.findMany({
    where: { id: { not: currentUserId } },
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
    select: {
      id: true,
      firstName: true,
      lastName: true,
      avatar: true,
      about: true,
      isOnline: true,
      lastSeen: true,
    },
  });

  return users.map(formatListUser);
};

export const updateAbout = async (userId: string, about: string) => {
  const user = await prisma.user.update({
    where: { id: userId },
    data: { about },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      avatar: true,
      about: true,
      isOnline: true,
      lastSeen: true,
    },
  });
  invalidateUserProfile(userId);
  userProfileCache.set(userId, user);
  return formatUser(user);
};

export const updateAvatar = async (userId: string, file: Express.Multer.File | undefined) => {
  if (!file) throw new AppError(400, "Avatar file is required", "FILE_REQUIRED");

  const currentUser = await prisma.user.findUnique({
    where: { id: userId },
    select: { avatarPublicId: true },
  });

  const uploaded = await uploadBuffer(file, "user_avatars");
  if (currentUser?.avatarPublicId) {
    await destroyAsset(currentUser.avatarPublicId);
  }

  const user = await prisma.user.update({
    where: { id: userId },
    data: {
      avatar: uploaded.url,
      avatarPublicId: uploaded.publicId,
    },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      avatar: true,
      about: true,
      isOnline: true,
      lastSeen: true,
    },
  });

  invalidateUserProfile(userId);
  userProfileCache.set(userId, user);
  return formatUser(user);
};
