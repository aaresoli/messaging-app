import { describe, expect, it } from "vitest";
import { groupChatSchema, messageSchema, registerSchema } from "../src/schemas.js";

describe("api schemas", () => {
  it("normalizes registration email and enforces password length", () => {
    const parsed = registerSchema.parse({
      firstName: " Alex ",
      lastName: " Reed ",
      email: "ALEX@EXAMPLE.COM",
      password: "password123"
    });

    expect(parsed.email).toBe("alex@example.com");
    expect(() =>
      registerSchema.parse({
        firstName: "Alex",
        lastName: "Reed",
        email: "alex@example.com",
        password: "short"
      })
    ).toThrow();
  });

  it("limits groups and messages to supported shapes", () => {
    expect(() => groupChatSchema.parse({ name: "Team", memberIds: [] })).toThrow();
    expect(messageSchema.parse({ content: "hello", type: "TEXT" }).type).toBe("TEXT");
    expect(() => messageSchema.parse({ content: "x", type: "SCRIPT" })).toThrow();
  });
});
