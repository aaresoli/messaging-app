import argon2 from "argon2";
import bcrypt from "bcrypt";

export type PasswordAlgorithm = "argon2id" | "bcrypt";

export const hashPassword = async (password: string) => ({
  hash: await argon2.hash(password, { type: argon2.argon2id }),
  algorithm: "argon2id" as const
});

export const verifyPassword = async (
  password: string,
  passwordHash: string,
  algorithm: string | null | undefined
) => {
  if (algorithm === "argon2id") {
    return argon2.verify(passwordHash, password);
  }

  return bcrypt.compare(password, passwordHash);
};
