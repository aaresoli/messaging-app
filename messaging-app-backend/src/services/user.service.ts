import { destroyAsset, uploadBuffer } from "../config/cloudinary.js";
import { prisma } from "../db/prisma.js";
import { AppError } from "../errors.js";
import { formatUser } from "./formatters.js";

export const listUsers = async (currentUserId: string) => {
  const users = await prisma.user.findMany({
    where: { id: { not: currentUserId } },
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      avatar: true,
      about: true,
      isOnline: true,
      lastSeen: true
    }
  });

  return users.map(formatUser);
};

export const updateAbout = async (userId: string, about: string) => {
  const user = await prisma.user.update({
    where: { id: userId },
    data: { about }
  });
  return formatUser(user);
};

export const updateAvatar = async (userId: string, file: Express.Multer.File | undefined) => {
  if (!file) throw new AppError(400, "Avatar file is required", "FILE_REQUIRED");

  const currentUser = await prisma.user.findUnique({
    where: { id: userId },
    select: { avatarPublicId: true }
  });

  const uploaded = await uploadBuffer(file, "user_avatars");
  if (currentUser?.avatarPublicId) {
    await destroyAsset(currentUser.avatarPublicId);
  }

  const user = await prisma.user.update({
    where: { id: userId },
    data: {
      avatar: uploaded.url,
      avatarPublicId: uploaded.publicId
    }
  });

  return formatUser(user);
};
