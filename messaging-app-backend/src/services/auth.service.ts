import { prisma } from "../db/prisma.js";
import { AppError } from "../errors.js";
import { hashPassword, verifyPassword } from "../auth/password.js";
import { formatUser } from "./formatters.js";

export const registerUser = async (input: {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
}) => {
  const existing = await prisma.user.findUnique({ where: { email: input.email } });
  if (existing) throw new AppError(409, "Email already in use", "EMAIL_IN_USE");

  const password = await hashPassword(input.password);
  const user = await prisma.user.create({
    data: {
      firstName: input.firstName,
      lastName: input.lastName,
      email: input.email,
      passwordHash: password.hash,
      passwordAlgorithm: password.algorithm
    }
  });

  return formatUser(user);
};

export const loginUser = async (email: string, password: string) => {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) throw new AppError(401, "Invalid email or password", "INVALID_CREDENTIALS");

  const isValid = await verifyPassword(password, user.passwordHash, user.passwordAlgorithm);
  if (!isValid) throw new AppError(401, "Invalid email or password", "INVALID_CREDENTIALS");

  if (user.passwordAlgorithm !== "argon2id") {
    const upgraded = await hashPassword(password);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: upgraded.hash,
        passwordAlgorithm: upgraded.algorithm
      }
    });
  }

  return formatUser(user);
};

export const getUserById = async (id: string) => {
  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) throw new AppError(404, "User not found", "USER_NOT_FOUND");
  return formatUser(user);
};
