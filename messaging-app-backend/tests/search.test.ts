import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../src/db/prisma.js", () => {
  const pool = { query: mocks.query };
  return { pool, prisma: { $pool: pool } };
});

import { getMessageWindow, messageWindowSchema } from "../src/services/messageWindow.service.js";
import { searchMessages, searchQuerySchema, toLikePattern } from "../src/services/search.service.js";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

beforeEach(() => mocks.query.mockReset());

describe("message search", () => {
  it("trims the text and accepts 2 to 100 characters", () => {
    expect(searchQuerySchema.parse({ q: "  hi " }).q).toBe("hi");
    for (const q of [undefined, " a ", "x".repeat(101), "a\0b", ["ab", "cd"]]) {
      expect(searchQuerySchema.safeParse({ q }).success).toBe(false);
    }
    expect(searchQuerySchema.safeParse({ q: "hi", chatId: "nope" }).success).toBe(false);
    expect(searchQuerySchema.safeParse({ q: "hi", cursor: `${"9".repeat(15)}_${uuid(1)}` }).success).toBe(false);
  });

  it("takes the wildcards of LIKE literally", () => {
    expect(toLikePattern("50%_a\\b")).toBe("%50\\%\\_a\\\\b%");
  });

  it("names direct chats after the other person and pages from the last result", async () => {
    const members = [
      { id: "me", firstName: "Me", lastName: "Myself" },
      { id: "you", firstName: "Casey", lastName: "Park" },
    ];
    mocks.query.mockResolvedValue({
      rows: Array.from({ length: 21 }, (_, i) => ({
        id: uuid(i),
        chatId: uuid(99),
        content: "hello",
        createdAt: new Date(1000 - i).toISOString(),
        sender: members[1],
        chatName: null,
        isGroup: false,
        members,
      })),
    });
    const page = await searchMessages("me", { q: "hello" });
    expect(page.results).toHaveLength(20);
    expect(page.results[0].chatName).toBe("Casey Park");
    expect(page.nextCursor).toBe(`981_${uuid(19)}`);
  });
});

describe("message window", () => {
  it("accepts one kind of position at a time", () => {
    const after = `1000_${uuid(1)}`;
    expect(messageWindowSchema.parse({ around: uuid(1) }).limit).toBe(30);
    expect(messageWindowSchema.safeParse({ after }).success).toBe(true);
    for (const query of [{}, { around: uuid(1), after }, { after, cursor: after }, { around: "x" }]) {
      expect(messageWindowSchema.safeParse(query).success).toBe(false);
    }
  });

  it("reads no messages for someone outside the chat", async () => {
    mocks.query.mockResolvedValue({ rows: [{ userId: "member" }] });
    await expect(
      getMessageWindow("stranger", uuid(50), { around: uuid(1), limit: 30 }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });
});
