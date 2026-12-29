import crypto from "node:crypto";
import type pg from "pg";
import { prisma } from "../db/prisma.js";
import { AppError } from "../errors.js";
import { hashPassword, verifyPassword } from "../auth/password.js";
import { userProfileCache } from "./cache.js";
import { formatUser, type UserLike } from "./formatters.js";

const getPool = () => (prisma as unknown as { $pool?: pg.Pool }).$pool;

// An unknown email is checked against this, so that it takes as long to refuse as a wrong password.
const decoyHash = hashPassword(crypto.randomUUID());

const userCols = `id, "firstName", "lastName", email, avatar, about, "isOnline", "lastSeen"`;

export const registerUser = async (input: {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
}) => {
  const existing = await prisma.user.findUnique({
    where: { email: input.email },
    select: { id: true },
  });
  if (existing) throw new AppError(409, "Email already in use", "EMAIL_IN_USE");

  const password = await hashPassword(input.password);
  const user = await prisma.user.create({
    data: {
      firstName: input.firstName,
      lastName: input.lastName,
      email: input.email,
      passwordHash: password.hash,
      passwordAlgorithm: password.algorithm,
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

  userProfileCache.set(user.id, user);
  return formatUser(user);
};

export const loginUser = async (email: string, password: string) => {
  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      avatar: true,
      about: true,
      isOnline: true,
      lastSeen: true,
      passwordHash: true,
      passwordAlgorithm: true,
    },
  });
  if (!user) {
    const decoy = await decoyHash;
    await verifyPassword(password, decoy.hash, decoy.algorithm);
    throw new AppError(401, "Invalid email or password", "INVALID_CREDENTIALS");
  }

  const isValid = await verifyPassword(password, user.passwordHash, user.passwordAlgorithm);
  if (!isValid) throw new AppError(401, "Invalid email or password", "INVALID_CREDENTIALS");

  if (user.passwordAlgorithm !== "argon2id") {
    const upgraded = await hashPassword(password);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: upgraded.hash,
        passwordAlgorithm: upgraded.algorithm,
      },
    });
  }

  const profile = {
    id: user.id,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    avatar: user.avatar,
    about: user.about,
    isOnline: user.isOnline,
    lastSeen: user.lastSeen,
  };
  userProfileCache.set(user.id, profile);
  return formatUser(profile);
};

/** The account behind a signed-in session. One that no longer exists counts as signed out. */
export const getUserById = async (id: string) => {
  const cached = userProfileCache.get(id);
  if (cached) return formatUser(cached);

  let user: UserLike | null;
  const pool = getPool();
  if (pool) {
    const res = await pool.query<UserLike & { email: string }>(
      `SELECT ${userCols} FROM "User" WHERE id = $1 LIMIT 1`,
      [id],
    );
    user = res.rows[0] ?? null;
  } else {
    user = await prisma.user.findUnique({ where: { id } });
  }

  if (!user) throw new AppError(401, "Invalid or expired session", "INVALID_TOKEN");
  userProfileCache.set(id, {
    id: user.id,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email ?? "",
    avatar: user.avatar ?? null,
    about: user.about ?? null,
    isOnline: Boolean(user.isOnline),
    lastSeen: user.lastSeen ?? new Date(),
  });
  return formatUser(user);
};
