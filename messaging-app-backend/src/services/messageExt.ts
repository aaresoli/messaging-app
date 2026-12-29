import type { Ext } from "./formatters.js";

const REPLY_PREVIEW_LENGTH = 200;

/** What a message carries beyond the packed fields: replies, edits, deletion and reactions. */
export type MessageExt = {
  revision?: number;
  edited?: true;
  deleted?: true;
  replyTo?: { id: string; senderId: string; type: string; content: string; deleted?: true };
  reactions?: Array<{ emoji: string; userIds: string[] }>;
};

/**
 * The same fields as `messageExt`, built by Postgres. `m` is the alias of the "Message" row. NULL for a
 * plain message, so an ordinary chat costs no extra lookups. An image's content is its address, so a
 * reply preview never includes it.
 */
export const messageExtSql = (m: string) => `
  CASE WHEN ${m}.revision > 0 OR ${m}."replyToId" IS NOT NULL THEN json_strip_nulls(json_build_object(
    'revision', NULLIF(${m}.revision, 0),
    'edited', CASE WHEN ${m}."editedAt" IS NOT NULL AND ${m}."deletedAt" IS NULL THEN true END,
    'deleted', CASE WHEN ${m}."deletedAt" IS NOT NULL THEN true END,
    'replyTo', CASE WHEN ${m}."deletedAt" IS NULL THEN (
      SELECT json_build_object(
        'id', original.id,
        'senderId', original."senderId",
        'type', original.type,
        'content', CASE WHEN original.type = 'TEXT' AND original."deletedAt" IS NULL
          THEN left(original.content, ${REPLY_PREVIEW_LENGTH}) ELSE '' END,
        'deleted', CASE WHEN original."deletedAt" IS NOT NULL THEN true END
      )
      FROM "Message" original WHERE original.id = ${m}."replyToId"
    ) END,
    'reactions', CASE WHEN ${m}.revision > 0 AND ${m}."deletedAt" IS NULL THEN (
      SELECT json_agg(json_build_object('emoji', g.emoji, 'userIds', g.ids) ORDER BY g.first, g.emoji)
      FROM (
        SELECT r.emoji, min(r."createdAt") AS first, json_agg(r."userId" ORDER BY r."createdAt", r.id) AS ids
        FROM "MessageReaction" r WHERE r."messageId" = ${m}.id GROUP BY r.emoji
      ) g
    ) END
  )) END`;

/** The relations `messageExt` reads, for Prisma queries. */
export const messageExtInclude = {
  replyTo: { select: { id: true, senderId: true, type: true, content: true, deletedAt: true } },
  reactions: {
    select: { emoji: true, userId: true },
    orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }],
  },
};

export type MessageExtSource = {
  revision?: number;
  editedAt?: Date | null;
  deletedAt?: Date | null;
  replyTo?: {
    id: string;
    senderId: string;
    type: string;
    content: string;
    deletedAt: Date | null;
  } | null;
  reactions?: Array<{ emoji: string; userId: string }>;
};

export const messageExt = (message: MessageExtSource): Ext | undefined => {
  if (!message.revision && !message.replyTo) return undefined;
  const ext: MessageExt = {};
  if (message.revision) ext.revision = message.revision;
  if (message.deletedAt) return { ...ext, deleted: true };
  if (message.editedAt) ext.edited = true;
  if (message.replyTo) {
    const { id, senderId, type, content, deletedAt } = message.replyTo;
    ext.replyTo = {
      id,
      senderId,
      type,
      content:
        type === "TEXT" && !deletedAt
          ? Array.from(content).slice(0, REPLY_PREVIEW_LENGTH).join("")
          : "",
      ...(deletedAt ? { deleted: true as const } : {}),
    };
  }
  const groups = new Map<string, string[]>();
  for (const { emoji, userId } of message.reactions ?? []) {
    groups.set(emoji, [...(groups.get(emoji) ?? []), userId]);
  }
  if (groups.size > 0) {
    ext.reactions = [...groups].map(([emoji, userIds]) => ({ emoji, userIds }));
  }
  return ext;
};
