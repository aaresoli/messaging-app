import { z } from "zod";
import { pool } from "../db/prisma.js";
import { AppError } from "../errors.js";
import {
  assertChatMember,
  encodeKeysetCursor,
  getMessages,
  parseKeysetCursor,
} from "./chat.service.js";
import { positionSchema } from "./search.service.js";

export const messageWindowSchema = z
  .object({
    around: z.string().uuid().optional(),
    after: positionSchema.optional(),
    cursor: z.undefined().optional(),
    limit: z.coerce.number().int().min(1).max(50).default(30),
  })
  .refine((query) => (query.around === undefined) !== (query.after === undefined), {
    message: "Use either around or after",
  });

type Position = { id: string; at: string };

const POSITION = `id, to_char(timestamp, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at`;

/**
 * Messages in the middle of a chat: on both sides of one message, or the ones following a position.
 * This only works out where the window ends. getMessages loads it, so the messages always carry the
 * same fields as in the normal list.
 */
export const getMessageWindow = async (
  userId: string,
  chatId: string,
  { around, after, limit }: z.infer<typeof messageWindowSchema>,
) => {
  await assertChatMember(chatId, userId);

  let start: Position;
  if (around) {
    const { rows } = await pool.query<Position>(
      `SELECT ${POSITION} FROM "Message" WHERE id = $1 AND "chatId" = $2`,
      [around, chatId],
    );
    if (!rows[0]) throw new AppError(404, "Message not found", "MESSAGE_NOT_FOUND");
    start = rows[0];
  } else {
    const parsed = parseKeysetCursor(after)!;
    start = { id: parsed.id, at: parsed.tsIso! };
  }

  const newerLimit = around ? Math.floor(limit / 2) : limit;
  const { rows: found } = await pool.query<Position>(
    `SELECT ${POSITION}
     FROM "Message"
     WHERE "chatId" = $1 AND (timestamp, id) > ($2::timestamp, $3)
     ORDER BY timestamp, id
     LIMIT $4`,
    [chatId, start.at, start.id, newerLimit + 1],
  );
  const newer = found.slice(0, newerLimit);
  const end = newer[newer.length - 1] ?? start;

  const count = around ? limit : newer.length;
  if (count === 0) return { messages: [], senders: {}, nextCursor: null, newerCursor: null };

  // The cursor leaves out the message it names, so point just past the last one wanted.
  const page = await getMessages(userId, chatId, {
    cursor: encodeKeysetCursor(end.at, `${end.id}0`),
    limit: count,
  });
  return {
    ...page,
    newerCursor: found.length > newerLimit ? encodeKeysetCursor(end.at, end.id) : null,
  };
};
