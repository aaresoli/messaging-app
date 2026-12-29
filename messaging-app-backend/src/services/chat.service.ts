import type pg from "pg";
import { destroyAsset, uploadBuffer } from "../config/cloudinary.js";
import { logger } from "../config/logger.js";
import { prisma } from "../db/prisma.js";
import { AppError } from "../errors.js";
import {
  cacheChatMembersSince,
  chatMembersCache,
  invalidateChatMembers,
  membershipTime,
  setCachedChatMembers,
  userProfileCache,
} from "./cache.js";
import {
  chatSettingsExt,
  computeChatName,
  formatChat,
  formatMessage,
  formatSenderSummary,
  formatSlimUser,
  withExt,
  type ChatSettings,
  type Ext,
  type MessageLike,
  type UserLike,
} from "./formatters.js";
import { assertReplyTarget } from "./messageActions.service.js";
import { messageExtInclude, messageExtSql } from "./messageExt.js";

const publicUserSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  avatar: true,
  about: true,
  isOnline: true,
  lastSeen: true,
};

const messageInclude = {
  ...messageExtInclude,
  sender: {
    select: publicUserSelect,
  },
};

const chatInclude = {
  members: {
    include: {
      user: {
        select: publicUserSelect,
      },
    },
  },
  messages: {
    take: 1,
    orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }],
    include: messageInclude,
  },
};

const TS_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const getPool = () => (prisma as unknown as { $pool?: pg.Pool }).$pool;

export const getDirectChatKey = (firstUserId: string, secondUserId: string) =>
  [firstUserId, secondUserId].sort().join(":");

export const getChatMemberIds = async (chatId: string): Promise<string[]> => {
  const cached = chatMembersCache.get(chatId);
  if (cached) return cached.ids;

  const since = membershipTime();
  const pool = getPool();
  if (pool) {
    const { rows } = await pool.query<{ userId: string }>(
      `SELECT "userId" FROM "ChatMember" WHERE "chatId" = $1`,
      [chatId],
    );
    const ids = rows.map((r) => r.userId);
    if (ids.length > 0 && !cacheChatMembersSince(since, chatId, ids)) return getChatMemberIds(chatId);
    return ids;
  }

  const members = await prisma.chatMember.findMany({
    where: { chatId },
    select: { userId: true },
  });
  const ids = members.map((member) => member.userId);
  if (ids.length > 0) cacheChatMembersSince(since, chatId, ids);
  return ids;
};

export const assertChatMember = async (chatId: string, userId: string) => {
  const cached = chatMembersCache.get(chatId);
  if (cached) {
    if (cached.set.has(userId)) return { chatId, userId };
    throw new AppError(403, "You are not a member of this chat", "NOT_CHAT_MEMBER");
  }

  const pool = getPool();
  if (pool) {
    const ids = await getChatMemberIds(chatId);
    if (ids.includes(userId)) return { chatId, userId };
    throw new AppError(403, "You are not a member of this chat", "NOT_CHAT_MEMBER");
  }

  const membership = await prisma.chatMember.findUnique({
    where: { chatId_userId: { chatId, userId } },
  });
  if (!membership) {
    throw new AppError(403, "You are not a member of this chat", "NOT_CHAT_MEMBER");
  }
  return membership;
};

export const listChats = async (userId: string) => {
  const since = membershipTime();
  const pool = getPool();
  if (pool) {
    const { rows } = await pool.query<{
      chats_json: Array<{
        id: string;
        name: string | null;
        isGroup: boolean;
        lastMessageAt: string;
        unreadCount: number;
        memberIds: string[];
        lastMessage: MessageLike | null;
      } & ChatSettings> | null;
      users_json: UserLike[] | null;
    }>(
      `WITH my_chats AS (
         SELECT
           c.id,
           c.name,
           c."isGroup",
           c."lastMessageAt" AS raw_last_msg_at,
           to_char(c."lastMessageAt", ${TS_FMT}) AS "lastMessageAt",
           my_cm."unreadCount" AS "unreadCount",
           my_cm.pinned,
           my_cm.muted,
           my_cm.archived,
           ARRAY(
             SELECT cm2."userId"
             FROM "ChatMember" cm2
             WHERE cm2."chatId" = c.id
           ) AS "memberIds",
           lm.msg AS "lastMessage"
         FROM "ChatMember" my_cm
         JOIN "Chat" c ON c.id = my_cm."chatId"
         LEFT JOIN LATERAL (
           SELECT json_build_object(
             'id', m.id,
             'senderId', m."senderId",
             'content', m.content,
             'type', m.type,
             'status', m.status,
             'createdAt', to_char(m.timestamp, ${TS_FMT}),
             'mediaUrl', m."mediaUrl",
             'mediaMimeType', m."mediaMimeType",
             'mediaSize', m."mediaSize",
             'ext', ${messageExtSql("m")}
           ) AS msg
           FROM "Message" m
           WHERE m."chatId" = c.id
           ORDER BY m.timestamp DESC, m.id DESC
           LIMIT 1
         ) lm ON true
         WHERE my_cm."userId" = $1
         ORDER BY my_cm.archived, my_cm.pinned DESC, c."lastMessageAt" DESC
       ),
       distinct_users AS (
         SELECT DISTINCT u.id, u."firstName", u."lastName", u.avatar, u."isOnline",
                to_char(u."lastSeen", ${TS_FMT}) AS "lastSeen"
         FROM my_chats mc
         JOIN LATERAL unnest(mc."memberIds") AS mid(uid) ON true
         JOIN "User" u ON u.id = mid.uid
       )
       SELECT
         (SELECT json_agg(row_to_json(mc)) FROM my_chats mc) AS chats_json,
         (SELECT json_agg(row_to_json(du)) FROM distinct_users du) AS users_json`,
      [userId],
    );

    const row = rows[0];
    const users: Record<string, unknown> = {};
    const usersById = new Map<string, UserLike>();
    for (const u of row?.users_json ?? []) {
      usersById.set(u.id, u);
      users[u.id] = formatSlimUser(u);
    }

    const chats = (row?.chats_json ?? []).map((c) => {
      const memberIds = c.memberIds ?? [];
      cacheChatMembersSince(since, c.id, memberIds);
      const members: UserLike[] = [];
      for (const id of memberIds) {
        const u = usersById.get(id);
        if (u) members.push(u);
      }
      return {
        id: c.id,
        name: computeChatName(c.name, members, userId),
        isGroup: c.isGroup,
        lastMessageAt: c.lastMessageAt,
        unreadCount: c.unreadCount,
        memberIds,
        lastMessage: c.lastMessage
          ? formatMessage(c.lastMessage, {
              includeChatId: false,
              includeSender: false,
            })
          : null,
        ...withExt(chatSettingsExt(c)),
      };
    });

    return { chats, users };
  }

  const rawChats = await prisma.chat.findMany({
    where: { members: { some: { userId } } },
    orderBy: { lastMessageAt: "desc" },
    include: chatInclude,
  });

  const users: Record<string, unknown> = {};
  const chats = rawChats.map((raw) => {
    const formatted = formatChat(raw, userId);
    Object.assign(users, formatted.users);
    return formatted.chat;
  });
  const rank = (ext?: Ext) => (ext?.archived ? 2 : ext?.pinned ? 0 : 1);
  chats.sort((a, b) => rank(a.ext) - rank(b.ext));
  return { chats, users };
};

export const getBootstrapChatsAndMessages = async (userId: string) => {
  const pool = getPool();
  if (!pool) {
    const chatsResult = await listChats(userId);
    const activeChatId = chatsResult.chats[0]?.id ?? null;
    const activeMessages = activeChatId
      ? await getMessages(userId, activeChatId, { limit: 30 })
      : null;
    return { ...chatsResult, activeChatId, activeMessages };
  }

  const since = membershipTime();
  const { rows } = await pool.query<{
    chats_json: Array<{
      id: string;
      name: string | null;
      isGroup: boolean;
      lastMessageAt: string;
      unreadCount: number;
      memberIds: string[];
      lastMessage: MessageLike | null;
    } & ChatSettings> | null;
    users_json: UserLike[] | null;
    top_messages: MessageLike[] | null;
  }>(
    `WITH my_chats AS (
       SELECT
         c.id,
         c.name,
         c."isGroup",
         c."lastMessageAt" AS raw_last_msg_at,
         to_char(c."lastMessageAt", ${TS_FMT}) AS "lastMessageAt",
         my_cm."unreadCount" AS "unreadCount",
         my_cm.pinned,
         my_cm.muted,
         my_cm.archived,
         ARRAY(
           SELECT cm2."userId"
           FROM "ChatMember" cm2
           WHERE cm2."chatId" = c.id
         ) AS "memberIds",
         lm.msg AS "lastMessage"
       FROM "ChatMember" my_cm
       JOIN "Chat" c ON c.id = my_cm."chatId"
       LEFT JOIN LATERAL (
         SELECT json_build_object(
           'id', m.id,
           'senderId', m."senderId",
           'content', m.content,
           'type', m.type,
           'status', m.status,
           'createdAt', to_char(m.timestamp, ${TS_FMT}),
           'mediaUrl', m."mediaUrl",
           'mediaMimeType', m."mediaMimeType",
           'mediaSize', m."mediaSize",
           'ext', ${messageExtSql("m")}
         ) AS msg
         FROM "Message" m
         WHERE m."chatId" = c.id
         ORDER BY m.timestamp DESC, m.id DESC
         LIMIT 1
       ) lm ON true
       WHERE my_cm."userId" = $1
       ORDER BY my_cm.archived, my_cm.pinned DESC, c."lastMessageAt" DESC
     ),
     distinct_users AS (
       SELECT DISTINCT u.id, u."firstName", u."lastName", u.avatar, u."isOnline",
              to_char(u."lastSeen", ${TS_FMT}) AS "lastSeen"
       FROM my_chats mc
       JOIN LATERAL unnest(mc."memberIds") AS mid(uid) ON true
       JOIN "User" u ON u.id = mid.uid
     ),
     top_chat AS (
       SELECT id FROM my_chats ORDER BY archived, pinned DESC, raw_last_msg_at DESC LIMIT 1
     ),
     top_msgs AS (
       SELECT
         m.id,
         m."senderId",
         m.content,
         m.type,
         m.status,
         to_char(m.timestamp, ${TS_FMT}) AS "createdAt",
         m."mediaUrl",
         m."mediaMimeType",
         m."mediaSize",
         ${messageExtSql("m")} AS ext
       FROM "Message" m
       WHERE m."chatId" = (SELECT id FROM top_chat)
       ORDER BY m.timestamp DESC, m.id DESC
       LIMIT 31
     )
     SELECT
       (SELECT json_agg(row_to_json(mc)) FROM my_chats mc) AS chats_json,
       (SELECT json_agg(row_to_json(du)) FROM distinct_users du) AS users_json,
       (SELECT json_agg(row_to_json(tm)) FROM top_msgs tm) AS top_messages`,
    [userId],
  );

  const row = rows[0];
  const users: Record<string, unknown> = {};
  const usersById = new Map<string, UserLike>();
  for (const u of row?.users_json ?? []) {
    usersById.set(u.id, u);
    users[u.id] = formatSlimUser(u);
  }

  const chats = (row?.chats_json ?? []).map((c) => {
    const memberIds = c.memberIds ?? [];
    cacheChatMembersSince(since, c.id, memberIds);
    const members: UserLike[] = [];
    for (const id of memberIds) {
      const u = usersById.get(id);
      if (u) members.push(u);
    }
    return {
      id: c.id,
      name: computeChatName(c.name, members, userId),
      isGroup: c.isGroup,
      lastMessageAt: c.lastMessageAt,
      unreadCount: c.unreadCount,
      memberIds,
      lastMessage: c.lastMessage
        ? formatMessage(c.lastMessage, { includeChatId: false, includeSender: false })
        : null,
      ...withExt(chatSettingsExt(c)),
    };
  });

  const activeChatId = chats[0]?.id ?? null;
  let activeMessages = null;
  if (activeChatId) {
    const rawMsgs = row?.top_messages ?? [];
    const hasMore = rawMsgs.length > 30;
    const page = hasMore ? rawMsgs.slice(0, 30) : rawMsgs;
    const oldest = page[page.length - 1];
    const nextCursor = hasMore && oldest ? encodeKeysetCursor(oldest.createdAt, oldest.id) : null;
    const senders: Record<string, unknown> = {};
    // Someone who has left a group is in none of the member lists, but their messages stay.
    const formerIds = Array.from(new Set(page.map((m) => m.senderId))).filter(
      (id) => !usersById.has(id),
    );
    if (formerIds.length > 0) {
      const { rows: former } = await pool.query<UserLike>(
        `SELECT id, "firstName", "lastName", avatar FROM "User" WHERE id = ANY($1::text[])`,
        [formerIds],
      );
      for (const u of former) senders[u.id] = formatSenderSummary(u);
    }
    for (const m of page) {
      const u = usersById.get(m.senderId);
      if (u && !senders[m.senderId]) senders[m.senderId] = formatSenderSummary(u);
    }
    activeMessages = {
      messages: page
        .reverse()
        .map((m) => formatMessage(m, { includeChatId: false, includeSender: false })),
      senders,
      nextCursor,
    };
  }

  return { chats, users, activeChatId, activeMessages };
};

export const startDirectChat = async (
  currentUserId: string,
  otherUserId: string,
) => {
  if (currentUserId === otherUserId) {
    throw new AppError(400, "You cannot start a chat with yourself", "INVALID_DIRECT_CHAT");
  }

  const otherUser = await prisma.user.findUnique({
    where: { id: otherUserId },
    select: { id: true },
  });
  if (!otherUser) throw new AppError(404, "User not found", "USER_NOT_FOUND");

  const directKey = getDirectChatKey(currentUserId, otherUserId);
  const existing = await prisma.chat.findFirst({
    where: {
      OR: [
        { directKey },
        {
          isGroup: false,
          AND: [
            { members: { some: { userId: currentUserId } } },
            { members: { some: { userId: otherUserId } } },
          ],
        },
      ],
    },
    include: chatInclude,
  });

  if (existing) {
    const formatted = formatChat(existing, currentUserId);
    setCachedChatMembers(formatted.chat.id, formatted.chat.memberIds);
    return formatted;
  }

  const chat = await prisma.chat
    .create({
      data: {
        directKey,
        isGroup: false,
        members: {
          create: [
            { userId: currentUserId, role: "OWNER" },
            { userId: otherUserId, role: "MEMBER" },
          ],
        },
      },
      include: chatInclude,
    })
    .catch(async (error) => {
      const racedChat = await prisma.chat.findUnique({
        where: { directKey },
        include: chatInclude,
      });
      if (racedChat) return racedChat;
      throw error;
    });

  const formatted = formatChat(chat, currentUserId);
  invalidateChatMembers(formatted.chat.id);
  setCachedChatMembers(formatted.chat.id, formatted.chat.memberIds);
  return formatted;
};

export const startGroupChat = async (
  currentUserId: string,
  name: string,
  memberIds: string[],
) => {
  const uniqueMemberIds = Array.from(new Set([currentUserId, ...memberIds]));

  const foundUsers = await prisma.user.findMany({
    where: { id: { in: uniqueMemberIds } },
    select: { id: true },
  });

  if (foundUsers.length !== uniqueMemberIds.length) {
    throw new AppError(400, "One or more selected users do not exist", "INVALID_GROUP_MEMBERS");
  }

  const chat = await prisma.chat.create({
    data: {
      name,
      isGroup: true,
      members: {
        create: uniqueMemberIds.map((userId) => ({
          userId,
          role: userId === currentUserId ? "OWNER" : "MEMBER",
        })),
      },
    },
    include: chatInclude,
  });

  const formatted = formatChat(chat, currentUserId);
  setCachedChatMembers(formatted.chat.id, formatted.chat.memberIds);
  return formatted;
};

export const parseKeysetCursor = (cursor?: string) => {
  if (!cursor) return null;
  const idx = cursor.indexOf("_");
  if (idx === -1) return { id: cursor, tsIso: null };
  const ms = Number(cursor.slice(0, idx));
  const id = cursor.slice(idx + 1);
  if (!Number.isFinite(ms) || !id) return { id: cursor, tsIso: null };
  return { id, tsIso: new Date(ms).toISOString() };
};

export const encodeKeysetCursor = (createdAt: Date | string, id: string) =>
  `${new Date(createdAt).getTime()}_${id}`;

export const getMessages = async (
  userId: string,
  chatId: string,
  options: { cursor?: string; limit: number; omitSenders?: boolean },
) => {
  await assertChatMember(chatId, userId);

  const pool = getPool();
  if (pool) {
    const parsed = parseKeysetCursor(options.cursor);
    const take = options.limit + 1;

    let rows: MessageLike[];
    if (!parsed) {
      const res = await pool.query<MessageLike>(
        `SELECT
           m.id,
           m."senderId",
           m.content,
           m.type,
           m.status,
           to_char(m.timestamp, ${TS_FMT}) AS "createdAt",
           m."mediaUrl",
           m."mediaMimeType",
           m."mediaSize",
           ${messageExtSql("m")} AS ext
         FROM "Message" m
         WHERE m."chatId" = $1
         ORDER BY m.timestamp DESC, m.id DESC
         LIMIT $2`,
        [chatId, take],
      );
      rows = res.rows;
    } else if (parsed.tsIso) {
      const res = await pool.query<MessageLike>(
        `SELECT
           m.id,
           m."senderId",
           m.content,
           m.type,
           m.status,
           to_char(m.timestamp, ${TS_FMT}) AS "createdAt",
           m."mediaUrl",
           m."mediaMimeType",
           m."mediaSize",
           ${messageExtSql("m")} AS ext
         FROM "Message" m
         WHERE m."chatId" = $1
           AND (m.timestamp, m.id) < ($2::timestamp, $3)
         ORDER BY m.timestamp DESC, m.id DESC
         LIMIT $4`,
        [chatId, parsed.tsIso, parsed.id, take],
      );
      rows = res.rows;
    } else {
      const res = await pool.query<MessageLike>(
        `SELECT
           m.id,
           m."senderId",
           m.content,
           m.type,
           m.status,
           to_char(m.timestamp, ${TS_FMT}) AS "createdAt",
           m."mediaUrl",
           m."mediaMimeType",
           m."mediaSize",
           ${messageExtSql("m")} AS ext
         FROM "Message" m
         WHERE m."chatId" = $1
           AND (m.timestamp, m.id) < (SELECT timestamp, id FROM "Message" WHERE id = $2)
         ORDER BY m.timestamp DESC, m.id DESC
         LIMIT $3`,
        [chatId, parsed.id, take],
      );
      rows = res.rows;
    }

    const hasMore = rows.length > options.limit;
    const page = hasMore ? rows.slice(0, options.limit) : rows;
    const oldest = page[page.length - 1];
    const nextCursor = hasMore && oldest ? encodeKeysetCursor(oldest.createdAt, oldest.id) : null;

    const cachedMembers = options.omitSenders ? chatMembersCache.get(chatId) : undefined;
    const senderIds = Array.from(new Set(page.map((m) => m.senderId))).filter(
      (sid) => !cachedMembers?.set.has(sid),
    );

    let senders: Record<string, unknown> | undefined;
    if (!options.omitSenders || senderIds.length > 0) {
      senders = {};
      const missingIds: string[] = [];

      for (const sid of senderIds) {
        const cached = userProfileCache.get(sid);
        if (cached) {
          senders[sid] = formatSenderSummary(cached);
        } else {
          missingIds.push(sid);
        }
      }

      if (missingIds.length > 0) {
        const { rows: userRows } = await pool.query<UserLike>(
          `SELECT id, "firstName", "lastName", avatar FROM "User" WHERE id = ANY($1::text[])`,
          [missingIds],
        );
        for (const u of userRows) {
          senders[u.id] = formatSenderSummary(u);
        }
      }
    }

    return {
      messages: page
        .reverse()
        .map((m) => formatMessage(m, { includeChatId: false, includeSender: false })),
      ...(senders !== undefined ? { senders } : {}),
      nextCursor,
    };
  }

  const parsed = parseKeysetCursor(options.cursor);
  const messages = await prisma.message.findMany({
    where: { chatId },
    take: options.limit + 1,
    skip: parsed ? 1 : 0,
    cursor: parsed ? { id: parsed.id } : undefined,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: messageInclude,
  });

  const hasMore = messages.length > options.limit;
  const page = hasMore ? messages.slice(0, options.limit) : messages;
  const oldest = page[page.length - 1];
  const nextCursor = hasMore && oldest ? encodeKeysetCursor(oldest.createdAt, oldest.id) : null;

  let senders: Record<string, unknown> | undefined;
  if (!options.omitSenders) {
    senders = {};
    for (const m of page) {
      if (m.sender && !senders[m.senderId]) {
        senders[m.senderId] = formatSenderSummary(m.sender);
      }
    }
  }

  return {
    messages: page
      .reverse()
      .map((m) => formatMessage(m, { includeChatId: false, includeSender: false })),
    ...(senders !== undefined ? { senders } : {}),
    nextCursor,
  };
};

// A client message ID marks retries of one message. If it belongs to a message in another chat,
// or to different text, returning that message would leak it and drop the new one.
const assertSameMessage = (
  existing: MessageLike,
  chatId: string,
  input: { type: "TEXT" | "IMAGE"; content?: string },
) => {
  // Once edited or deleted, the text that was first sent is gone, so there is nothing to compare.
  const { ext } = formatMessage(existing);
  const sameContent =
    input.type === "IMAGE" ||
    Boolean(ext?.edited || ext?.deleted) ||
    existing.content === input.content;
  if (existing.chatId !== chatId || existing.type !== input.type || !sameContent) {
    throw new AppError(409, "This message ID is already in use", "MESSAGE_ID_IN_USE");
  }
};

const isUniqueViolation = (error: unknown) =>
  typeof error === "object" && error !== null && (error as { code?: unknown }).code === "23505";

export const sendMessageFast = async (
  userId: string,
  chatId: string,
  input: {
    content?: string;
    type: "TEXT" | "IMAGE";
    clientMessageId?: string;
    replyToId?: string;
    file?: Express.Multer.File;
  },
) => {
  if (input.type === "TEXT" && !input.content) {
    throw new AppError(400, "Message content is required", "CONTENT_REQUIRED");
  }

  const pool = getPool();
  if (pool) {
    // Check cached membership first before any image upload!
    const cachedMembers = chatMembersCache.get(chatId);
    if (cachedMembers && !cachedMembers.set.has(userId)) {
      throw new AppError(403, "You are not a member of this chat", "NOT_CHAT_MEMBER");
    }
    if (!cachedMembers) {
      await assertChatMember(chatId, userId);
    }
    if (input.replyToId) await assertReplyTarget(chatId, input.replyToId);

    let media: {
      url: string;
      publicId: string;
      mimeType: string;
      size: number;
    } | null = null;

    if (input.type === "IMAGE") {
      if (!input.file) throw new AppError(400, "Image file is required", "FILE_REQUIRED");
      media = await uploadBuffer(input.file, "image_messages");
    }

    const nowIso = new Date().toISOString();
    const content = input.type === "IMAGE" ? (media?.url ?? "") : (input.content ?? "");

    try {
      const since = membershipTime();
      const store = () => pool.query<{
        is_member: boolean;
        created: boolean;
        member_ids: string[] | null;
        msg: MessageLike | null;
        sender: UserLike | null;
      }>(
        // Locking the chat, then the sender's own row, waits for any membership change in progress.
        // A sender who was removed meanwhile is then no longer found.
        `WITH membership AS (
           SELECT 1 FROM "ChatMember"
           WHERE "chatId" = (SELECT id FROM "Chat" WHERE id = $1 FOR NO KEY UPDATE) AND "userId" = $2
           FOR KEY SHARE
         ),
         existing AS (
           SELECT m.id, m."chatId", m."senderId", m.content, m.type, m.status,
                  m."clientMessageId", to_char(m.timestamp, ${TS_FMT}) AS "createdAt",
                  m."mediaUrl", m."mediaMimeType", m."mediaSize",
                  ${messageExtSql("m")} AS ext
           FROM "Message" m
           WHERE $5::text IS NOT NULL AND m."senderId" = $2 AND m."clientMessageId" = $5
           LIMIT 1
         ),
         inserted AS (
           INSERT INTO "Message" AS m (
             id, "chatId", "senderId", content, type, status, "clientMessageId",
             "mediaUrl", "mediaPublicId", "mediaMimeType", "mediaSize", timestamp, "updatedAt",
             "replyToId"
           )
           SELECT
             gen_random_uuid()::text, $1, $2, $3, $4::"MessageType", 'SENT'::"MessageStatus", $5,
             $6, $7, $8, $9, $10::timestamp, $10::timestamp, $11
           WHERE EXISTS (SELECT 1 FROM membership) AND NOT EXISTS (SELECT 1 FROM existing)
           RETURNING
             id, "chatId", "senderId", content, type, status, "clientMessageId",
             to_char(timestamp, ${TS_FMT}) AS "createdAt",
             "mediaUrl", "mediaMimeType", "mediaSize",
             ${messageExtSql("m")} AS ext
         ),
         upd_chat AS (
           UPDATE "Chat" SET "lastMessageAt" = $10::timestamp, "updatedAt" = $10::timestamp
           WHERE id = $1 AND EXISTS (SELECT 1 FROM inserted)
         ),
         upd_unread AS (
           UPDATE "ChatMember" SET "unreadCount" = "unreadCount" + 1,
             archived = archived AND muted
           WHERE "chatId" = $1 AND "userId" <> $2 AND EXISTS (SELECT 1 FROM inserted)
         ),
         member_ids AS (
           SELECT array_agg("userId") AS ids FROM "ChatMember" WHERE "chatId" = $1
         )
         SELECT
           EXISTS (SELECT 1 FROM membership) AS is_member,
           EXISTS (SELECT 1 FROM inserted) AS created,
           (SELECT ids FROM member_ids) AS member_ids,
           COALESCE((SELECT row_to_json(i) FROM inserted i), (SELECT row_to_json(e) FROM existing e)) AS msg,
           (SELECT json_build_object('id', u.id, 'firstName', u."firstName", 'lastName', u."lastName", 'avatar', u.avatar)
            FROM "User" u WHERE u.id = $2) AS sender`,
        [
          chatId,
          userId,
          content,
          input.type,
          input.clientMessageId ?? null,
          media?.url ?? null,
          media?.publicId ?? null,
          media?.mimeType ?? null,
          media?.size ?? null,
          nowIso,
          input.replyToId ?? null,
        ],
      );

      // Two copies of one message can race to the insert. The loser runs again and finds the winner.
      const { rows } = await store().catch((error: unknown) => {
        if (isUniqueViolation(error)) return store();
        throw error;
      });

      const row = rows[0];
      if (!row?.is_member || !row.msg) {
        if (media?.publicId) {
          await Promise.resolve(destroyAsset(media.publicId)).catch(() => undefined);
        }
        throw new AppError(403, "You are not a member of this chat", "NOT_CHAT_MEMBER");
      }

      if (!row.created) assertSameMessage(row.msg, chatId, input);

      if (!row.created && media?.publicId) {
        await Promise.resolve(destroyAsset(media.publicId)).catch((error) => {
          logger.warn(
            { error, publicId: media?.publicId },
            "Failed to clean up duplicate uploaded message media",
          );
        });
      }

      let memberIds = row.member_ids ?? [];
      if (memberIds.length > 0 && !cacheChatMembersSince(since, chatId, memberIds)) {
        memberIds = await getChatMemberIds(chatId);
      }

      const formatted = formatMessage(
        { ...row.msg, sender: row.sender },
        { includeChatId: true, includeSender: true },
      );

      return { message: formatted, memberIds, created: row.created };
    } catch (error) {
      if (media?.publicId) {
        await Promise.resolve(destroyAsset(media.publicId)).catch((cleanupError) => {
          logger.warn(
            { error: cleanupError, publicId: media?.publicId },
            "Failed to clean up uploaded message media",
          );
        });
      }
      throw error;
    }
  }

  // Fallback Prisma path (used when pool is absent, e.g., unit tests mocking prisma)
  await assertChatMember(chatId, userId);
  if (input.replyToId) await assertReplyTarget(chatId, input.replyToId);

  if (input.clientMessageId) {
    const existing = await prisma.message.findUnique({
      where: {
        senderId_clientMessageId: {
          senderId: userId,
          clientMessageId: input.clientMessageId,
        },
      },
      include: messageInclude,
    });
    if (existing) {
      assertSameMessage(existing, chatId, input);
      return {
        message: formatMessage(existing, { includeChatId: true, includeSender: true }),
        memberIds: await getChatMemberIds(chatId),
        created: false,
      };
    }
  }

  let media: {
    url: string;
    publicId: string;
    mimeType: string;
    size: number;
  } | null = null;

  if (input.type === "IMAGE") {
    if (!input.file) throw new AppError(400, "Image file is required", "FILE_REQUIRED");
    media = await uploadBuffer(input.file, "image_messages");
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      if (input.clientMessageId) {
        const existing = await tx.message.findUnique({
          where: {
            senderId_clientMessageId: {
              senderId: userId,
              clientMessageId: input.clientMessageId,
            },
          },
          include: messageInclude,
        });
        if (existing) {
          assertSameMessage(existing, chatId, input);
          return { message: existing, created: false };
        }
      }

      const message = await tx.message.create({
        data: {
          chatId,
          senderId: userId,
          content: input.type === "IMAGE" ? (media?.url ?? "") : (input.content ?? ""),
          type: input.type,
          status: "SENT",
          clientMessageId: input.clientMessageId,
          replyToId: input.replyToId,
          mediaUrl: media?.url,
          mediaPublicId: media?.publicId,
          mediaMimeType: media?.mimeType,
          mediaSize: media?.size,
        },
        include: messageInclude,
      });

      await tx.chat.update({
        where: { id: chatId },
        data: { lastMessageAt: message.createdAt },
      });

      await tx.chatMember.updateMany({
        where: {
          chatId,
          userId: { not: userId },
        },
        data: {
          unreadCount: { increment: 1 },
        },
      });
      await tx.chatMember.updateMany({
        where: { chatId, userId: { not: userId }, archived: true, muted: false },
        data: { archived: false },
      });

      return { message, created: true };
    });

    if (!result.created && media?.publicId) {
      await Promise.resolve(destroyAsset(media.publicId)).catch((error) => {
        logger.warn(
          { error, publicId: media?.publicId },
          "Failed to clean up duplicate uploaded message media",
        );
      });
    }

    return {
      message: formatMessage(result.message, { includeChatId: true, includeSender: true }),
      memberIds: await getChatMemberIds(chatId),
      created: result.created,
    };
  } catch (error) {
    if (media?.publicId) {
      await Promise.resolve(destroyAsset(media.publicId)).catch((cleanupError) => {
        logger.warn(
          { error: cleanupError, publicId: media?.publicId },
          "Failed to clean up uploaded message media",
        );
      });
    }
    throw error;
  }
};

export const sendMessage = async (
  userId: string,
  chatId: string,
  input: {
    content?: string;
    type: "TEXT" | "IMAGE";
    clientMessageId?: string;
    replyToId?: string;
    file?: Express.Multer.File;
  },
) => {
  const { message } = await sendMessageFast(userId, chatId, input);
  return message;
};

export const markChatRead = async (userId: string, chatId: string) => {
  const pool = getPool();
  if (pool) {
    const nowIso = new Date().toISOString();
    const { rowCount } = await pool.query(
      `UPDATE "ChatMember"
       SET "unreadCount" = 0, "lastReadAt" = $3::timestamp
       WHERE "chatId" = $1 AND "userId" = $2`,
      [chatId, userId, nowIso],
    );
    if (!rowCount) {
      throw new AppError(403, "You are not a member of this chat", "NOT_CHAT_MEMBER");
    }
    return nowIso;
  }

  await assertChatMember(chatId, userId);
  const now = new Date();
  await prisma.chatMember.update({
    where: { chatId_userId: { chatId, userId } },
    data: {
      unreadCount: 0,
      lastReadAt: now,
    },
  });
  return now.toISOString();
};
