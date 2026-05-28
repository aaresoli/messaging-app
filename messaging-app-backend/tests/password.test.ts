import bcrypt from "bcrypt";
import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../src/auth/password.js";

describe("password hashing", () => {
  it("hashes and verifies new argon2id passwords", async () => {
    const password = await hashPassword("correct horse battery staple");

    await expect(
      verifyPassword("correct horse battery staple", password.hash, password.algorithm)
    ).resolves.toBe(true);
    await expect(verifyPassword("wrong password", password.hash, password.algorithm)).resolves.toBe(
      false
    );
  });

  it("verifies legacy bcrypt hashes for existing users", async () => {
    const hash = await bcrypt.hash("pass123", 10);

    await expect(verifyPassword("pass123", hash, "bcrypt")).resolves.toBe(true);
  });
});
