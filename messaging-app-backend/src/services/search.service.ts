import { z } from "zod";
import { pool } from "../db/prisma.js";
import { encodeKeysetCursor, parseKeysetCursor } from "./chat.service.js";
import { computeChatName, formatSenderSummary, type UserLike } from "./formatters.js";

const PAGE_SIZE = 20;

/** The time and id of a message. Fourteen digits is the longest time Postgres can read back. */
export const positionSchema = z
  .string()
  .regex(/^\d{1,14}_[0-9a-f-]{36}$/i, "Invalid cursor");

export const searchQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .min(2)
    .max(100)
    // Postgres text cannot hold a null character.
    .refine((value) => !value.includes("\0"), "Invalid character"),
  chatId: z.string().uuid().optional(),
  cursor: positionSchema.optional(),
});

/** Matches the text anywhere in a message, with the wildcards of LIKE taken literally. */
export const toLikePattern = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

type SearchRow = {
  id: string;
  chatId: string;
  content: string;
  createdAt: string;
  sender: UserLike;
  chatName: string | null;
  isGroup: boolean;
  members: UserLike[] | null;
};

export const searchMessages = async (
  userId: string,
  { q, chatId, cursor }: z.infer<typeof searchQuerySchema>,
) => {
  const params: unknown[] = [userId, toLikePattern(q), PAGE_SIZE + 1];
  let filters = "";
  if (chatId) {
    params.push(chatId);
    filters += ` AND m."chatId" = $${params.length}`;
  }
  const position = parseKeysetCursor(cursor);
  if (position) {
    params.push(position.tsIso, position.id);
    filters += ` AND (m.timestamp, m.id) < ($${params.length - 1}::timestamp, $${params.length})`;
  }

  const { rows } = await pool.query<SearchRow>(
    `WITH found AS (
       SELECT m.id, m."chatId", m."senderId", m.content, m.timestamp
       FROM "Message" m
       JOIN "ChatMember" me ON me."chatId" = m."chatId" AND me."userId" = $1
       WHERE m.type = 'TEXT' AND m.content ILIKE $2${filters}
       ORDER BY m.timestamp DESC, m.id DESC
       LIMIT $3
     )
     SELECT
       f.id,
       f."chatId",
       f.content,
       to_char(f.timestamp, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
       json_build_object('id', u.id, 'firstName', u."firstName", 'lastName', u."lastName") AS sender,
       c.name AS "chatName",
       c."isGroup",
       CASE WHEN c.name IS NULL THEN (
         SELECT json_agg(json_build_object(
           'id', mu.id, 'firstName', mu."firstName", 'lastName', mu."lastName"
         ))
         FROM "ChatMember" cm
         JOIN "User" mu ON mu.id = cm."userId"
         WHERE cm."chatId" = c.id
       ) END AS members
     FROM found f
     JOIN "Chat" c ON c.id = f."chatId"
     JOIN "User" u ON u.id = f."senderId"
     ORDER BY f.timestamp DESC, f.id DESC`,
    params,
  );

  const page = rows.slice(0, PAGE_SIZE);
  const last = page[page.length - 1];
  return {
    results: page.map((row) => ({
      id: row.id,
      chatId: row.chatId,
      chatName: computeChatName(row.chatName, row.members ?? [], userId),
      isGroup: row.isGroup,
      sender: formatSenderSummary(row.sender),
      content: row.content,
      createdAt: row.createdAt,
    })),
    nextCursor:
      rows.length > PAGE_SIZE && last ? encodeKeysetCursor(last.createdAt, last.id) : null,
  };
};
