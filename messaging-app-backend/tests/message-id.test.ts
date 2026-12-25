import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    $pool: undefined as { query: ReturnType<typeof vi.fn> } | undefined,
    chatMember: { findUnique: vi.fn(), findMany: vi.fn() },
    message: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
  uploadBuffer: vi.fn(),
  destroyAsset: vi.fn(),
}));

vi.mock("../src/db/prisma.js", () => ({ prisma: mocks.prisma }));
vi.mock("../src/config/cloudinary.js", () => ({
  uploadBuffer: mocks.uploadBuffer,
  destroyAsset: mocks.destroyAsset,
}));
vi.mock("../src/config/logger.js", () => ({ logger: { warn: vi.fn() } }));

const { sendMessageFast } = await import("../src/services/chat.service.js");

const stored = {
  id: "message-1",
  chatId: "chat-bob",
  senderId: "ann",
  content: "private to Bob",
  type: "TEXT",
  status: "SENT",
  clientMessageId: "client-1",
  createdAt: "2026-12-25T00:00:00.000Z",
};
const reused = { statusCode: 409, code: "CLIENT_MESSAGE_ID_REUSED" };
const text = (content: string) => ({ type: "TEXT" as const, content, clientMessageId: "client-1" });

describe("a repeated client message id", () => {
  afterEach(() => {
    vi.resetAllMocks();
    mocks.prisma.$pool = undefined;
  });

  const withPool = () => {
    const query = vi.fn(async (sql: string) =>
      sql.includes("WITH membership")
        ? { rows: [{ is_member: true, created: false, member_ids: ["ann", "x"], msg: stored, sender: null }] }
        : { rows: [{ "?column?": 1, userId: "ann" }], rowCount: 1 },
    );
    mocks.prisma.$pool = { query };
  };

  it("never returns another chat's message (SQL path)", async () => {
    withPool();
    await expect(sendMessageFast("ann", "chat-cat", text("hello Cat"))).rejects.toMatchObject(reused);
  });

  it("removes the uploaded image once when it is refused", async () => {
    withPool();
    mocks.uploadBuffer.mockResolvedValue({ url: "u", publicId: "p", mimeType: "image/png", size: 1 });
    const file = { buffer: Buffer.from("x"), mimetype: "image/png", size: 1 } as Express.Multer.File;
    await expect(
      sendMessageFast("ann", "chat-cat", { type: "IMAGE", clientMessageId: "client-1", file }),
    ).rejects.toMatchObject(reused);
    expect(mocks.destroyAsset).toHaveBeenCalledTimes(1);
  });

  it("returns the stored message for a retry in the same chat (SQL path)", async () => {
    withPool();
    const { message } = await sendMessageFast("ann", "chat-bob", text("private to Bob"));
    expect(message).toMatchObject({ id: "message-1", chatId: "chat-bob" });
  });

  it("never returns another chat's message (Prisma path)", async () => {
    mocks.prisma.chatMember.findUnique.mockResolvedValue({ id: "member-1" });
    mocks.prisma.message.findUnique.mockResolvedValue(stored);
    await expect(sendMessageFast("ann", "chat-cat", text("hello Cat"))).rejects.toMatchObject(reused);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });
});
