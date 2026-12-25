import { afterEach, describe, expect, it, vi } from "vitest";
import { isValidCsrfToken } from "../src/auth/csrf.js";
import { parseEnv } from "../src/config/env.js";

const mocks = vi.hoisted(() => ({
  prisma: {
    chatMember: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
    },
    message: {
      findUnique: vi.fn(),
    },
    $transaction: vi.fn(),
  },
  uploadBuffer: vi.fn(),
  destroyAsset: vi.fn(),
  logger: {
    warn: vi.fn(),
  },
}));

vi.mock("../src/db/prisma.js", () => ({ prisma: mocks.prisma }));
vi.mock("../src/config/cloudinary.js", () => ({
  uploadBuffer: mocks.uploadBuffer,
  destroyAsset: mocks.destroyAsset,
}));
vi.mock("../src/config/logger.js", () => ({ logger: mocks.logger }));

describe("production hardening", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("requires explicit production secrets", () => {
    expect(() =>
      parseEnv({
        NODE_ENV: "production",
        DATABASE_URL:
          "postgresql://postgres:postgres@localhost:5432/messaging_app",
        CLIENT_URL: "https://example.com",
      }),
    ).toThrow(/JWT_ACCESS_SECRET/);
  });

  it("accepts explicit production configuration", () => {
    const secret = "x".repeat(32);

    expect(
      parseEnv({
        NODE_ENV: "production",
        DATABASE_URL:
          "postgresql://postgres:postgres@localhost:5432/messaging_app",
        CLIENT_URL: "https://example.com",
        JWT_ACCESS_SECRET: secret,
        JWT_REFRESH_SECRET: secret,
        COOKIE_SECRET: secret,
        CSRF_SECRET: secret,
      }),
    ).toMatchObject({
      NODE_ENV: "production",
      CLIENT_URL: "https://example.com",
    });
  });

  it("rejects malformed CSRF tokens without throwing", () => {
    expect(isValidCsrfToken("nonce.short")).toBe(false);
    expect(isValidCsrfToken("missing-signature")).toBe(false);
  });

  it("uses a stable direct-chat key regardless of member order", async () => {
    const { getDirectChatKey } =
      await import("../src/services/chat.service.js");

    expect(getDirectChatKey("user-b", "user-a")).toBe("user-a:user-b");
  });

  it("never reuses a message ID across chats or texts", async () => {
    const { sendMessageFast } = await import("../src/services/chat.service.js");
    const send = (chatId: string, content: string) =>
      sendMessageFast("sender-1", chatId, { type: "TEXT", content, clientMessageId: "client-1" });
    mocks.prisma.chatMember.findUnique.mockResolvedValue({ id: "member-1" });
    mocks.prisma.chatMember.findMany.mockResolvedValue([{ userId: "sender-1" }]);
    mocks.prisma.message.findUnique.mockResolvedValue({
      id: "message-1",
      chatId: "chat-1",
      senderId: "sender-1",
      content: "private",
      type: "TEXT",
      status: "SENT",
      createdAt: new Date(0),
    });

    await expect(send("chat-2", "hello")).rejects.toMatchObject({ statusCode: 409 });
    await expect(send("chat-2", "private")).rejects.toMatchObject({ statusCode: 409 });
    await expect(send("chat-1", "hello")).rejects.toMatchObject({ statusCode: 409 });
    await expect(send("chat-1", "private")).resolves.toMatchObject({ created: false });
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("cleans up uploaded media if message persistence fails", async () => {
    const { sendMessage } = await import("../src/services/chat.service.js");
    const uploaded = {
      url: "https://cdn.example.com/image.png",
      publicId: "image_messages/123",
      mimeType: "image/png",
      size: 12,
    };

    mocks.prisma.chatMember.findUnique.mockResolvedValue({ id: "member-1" });
    mocks.prisma.message.findUnique.mockResolvedValue(null);
    mocks.uploadBuffer.mockResolvedValue(uploaded);
    mocks.prisma.$transaction.mockRejectedValue(new Error("db failed"));

    await expect(
      sendMessage("sender-1", "chat-1", {
        type: "IMAGE",
        clientMessageId: "client-1",
        file: {
          buffer: Buffer.from("image"),
          mimetype: "image/png",
          size: 12,
        } as Express.Multer.File,
      }),
    ).rejects.toThrow("db failed");

    expect(mocks.destroyAsset).toHaveBeenCalledWith(uploaded.publicId);
  });
});
