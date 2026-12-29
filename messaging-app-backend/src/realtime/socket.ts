import type { Server as HttpServer } from "node:http";
import { parse as parseCookie } from "cookie";
import { Server, type Socket } from "socket.io";
import { ACCESS_COOKIE, verifyAccessToken, type Session } from "../auth/tokens.js";
import { allowedOrigins } from "../config/env.js";
import { logger } from "../config/logger.js";
import { pool, prisma } from "../db/prisma.js";
import { chatIdSchema, socketTextMessageSchema } from "../schemas.js";
import { invalidateUserProfile } from "../services/cache.js";
import {
  assertChatMember,
  getChatMemberIds,
  markChatRead,
  sendMessageFast,
} from "../services/chat.service.js";
import type { FormattedMessage } from "../services/formatters.js";
import {
  W3_ACK_SUBTYPE,
  parser as hybridServerParser,
  tagW3Ack,
  tagW3Event,
} from "./binaryParser.js";
import { trackSessionSocket } from "./sessionSockets.js";
import { clearSocketLimits, exceededSocketLimit, type LimitedAction } from "./socketLimits.js";
import {
  WIRE_BINARY_VERSION,
  WIRE_EVENT,
  WIRE_VERSION,
  b64ToUuid,
  encodeSendAck,
  encodeWireChatUpdated,
  encodeWireMessageNew,
  encodeWirePresence,
  toEpochMs,
  uuidToB64,
  type WireJoinAck,
  type WireMessageLike,
  type WireUserPair,
  type WireUserRef,
} from "./socketWire.js";

let io: Server | null = null;
const onlineSocketCounts = new Map<string, number>();
const offlineTimers = new Map<string, ReturnType<typeof setTimeout>>();

const chatRoom = (chatId: string) => `chat:${chatId}`;
const userRoom = (userId: string) => `user:${userId}`;

type SocketWireData = {
  user?: { id: string; email: string };
  joinedChatIds?: Set<string>;
  wireVersion?: number;
  t0Ms?: number;
  t0Sent?: boolean;
  chatToAlias?: Map<string, number>;
  aliasToChat?: Map<number, string>;
  nextAliasId?: number;
  userToAlias?: Map<string, number>;
  nextUserAliasId?: number;
};

const isWireCompactSocket = (socket: { data: SocketWireData }) =>
  (socket.data.wireVersion ?? 1) >= WIRE_VERSION;

const isWireV3Socket = (socket: { data: SocketWireData }) =>
  socket.data.wireVersion === WIRE_BINARY_VERSION;

const emitWire = (
  target: Socket,
  event: string,
  payload: unknown,
) => {
  if (isWireV3Socket(target)) {
    target.emit(event, tagW3Event(event, payload));
  } else {
    target.emit(event, payload);
  }
};

const sendWireAck = (
  socket: Socket,
  ack: ((res: unknown) => void) | undefined,
  subtype: number,
  payload: unknown,
) => {
  if (typeof ack !== "function") return;
  if (isWireV3Socket(socket)) {
    ack(tagW3Ack(subtype, payload));
  } else {
    ack(payload);
  }
};

// The client decides what the last argument is, so it may not be a callback.
const reply = (ack: unknown, payload: unknown) => {
  if (typeof ack === "function") ack(payload);
};

const refuseOverLimit = (socket: Socket, action: LimitedAction, ack: unknown) => {
  // Nobody waits for an answer to a typing event, so it is just dropped.
  if (action === "typing" || typeof ack !== "function") return;
  const message = "You're going too fast. Wait a moment and try again.";
  if (!isWireCompactSocket(socket)) return reply(ack, { ok: false, message });
  const subtype = { send: W3_ACK_SUBTYPE.MS, join: W3_ACK_SUBTYPE.CJ, read: W3_ACK_SUBTYPE.MR }[action];
  sendWireAck(
    socket,
    ack as (res: unknown) => void,
    subtype,
    action === "read" ? [0] : [0, message],
  );
};

const joinedChats = (socket: { data: SocketWireData }) => {
  if (!socket.data.joinedChatIds) socket.data.joinedChatIds = new Set();
  return socket.data.joinedChatIds;
};

const assertJoinedChat = (
  socket: { data: SocketWireData },
  chatId: string,
) => {
  if (!joinedChats(socket).has(chatId)) throw new Error("Not joined to chat");
};

const getChatAlias = (socket: { data: SocketWireData }, chatId: string) =>
  socket.data.chatToAlias?.get(chatId);

const getOrCreateChatAlias = (socket: { data: SocketWireData }, chatId: string) => {
  if (!socket.data.chatToAlias) socket.data.chatToAlias = new Map();
  if (!socket.data.aliasToChat) socket.data.aliasToChat = new Map();
  const existing = socket.data.chatToAlias.get(chatId);
  if (existing !== undefined) return existing;
  const aliasId = socket.data.nextAliasId ?? 0;
  socket.data.nextAliasId = aliasId + 1;
  socket.data.chatToAlias.set(chatId, aliasId);
  socket.data.aliasToChat.set(aliasId, chatId);
  return aliasId;
};

const registerUserAlias = (
  socket: { data: SocketWireData },
  userId: string,
): { alias: number; isNew: boolean } => {
  if (!socket.data.userToAlias) socket.data.userToAlias = new Map();
  const existing = socket.data.userToAlias.get(userId);
  if (existing !== undefined) return { alias: existing, isNew: false };
  const alias = socket.data.nextUserAliasId ?? 0;
  socket.data.nextUserAliasId = alias + 1;
  socket.data.userToAlias.set(userId, alias);
  return { alias, isNew: true };
};

const encodeUserRefForSocket = (
  socket: { data: SocketWireData },
  userId: string,
): WireUserRef => {
  const { alias, isNew } = registerUserAlias(socket, userId);
  return isNew ? [alias, uuidToB64(userId)] : alias;
};

const encodeTsForSocket = (
  socket: { data: SocketWireData },
  ts: Date | string | number | undefined,
): number => {
  const ms = toEpochMs(ts);
  if (socket.data.t0Sent && socket.data.t0Ms !== undefined) {
    return ms - socket.data.t0Ms;
  }
  return ms;
};

const resolveChatRef = (socket: { data: SocketWireData }, ref: unknown): string | null => {
  if (typeof ref === "number") {
    return socket.data.aliasToChat?.get(ref) ?? null;
  }
  if (typeof ref === "string") {
    return b64ToUuid(ref);
  }
  return null;
};

const persistPresence = async (userId: string, isOnline: boolean, lastSeen: Date) => {
  invalidateUserProfile(userId);
  try {
    if (pool) {
      await pool.query(
        `UPDATE "User" SET "isOnline" = $2, "lastSeen" = $3::timestamp WHERE id = $1`,
        [userId, isOnline, lastSeen.toISOString()],
      );
    } else {
      await prisma.user.update({
        where: { id: userId },
        data: { isOnline, lastSeen },
      });
    }
  } catch (error) {
    logger.warn({ error, userId }, "Failed to persist presence update");
  }
};

const getPeerUserIds = async (userId: string): Promise<string[]> => {
  try {
    let rawIds: string[] = [];
    if (pool) {
      const { rows } = await pool.query<{ userId: string }>(
        `SELECT DISTINCT cm2."userId"
         FROM "ChatMember" cm1
         JOIN "ChatMember" cm2 ON cm2."chatId" = cm1."chatId"
         WHERE cm1."userId" = $1 AND cm2."userId" <> $1`,
        [userId],
      );
      rawIds = rows.map((r) => r.userId);
    } else if (prisma?.chatMember?.findMany) {
      const rows = await prisma.chatMember.findMany({
        where: {
          userId: { not: userId },
          chat: { members: { some: { userId } } },
        },
        select: { userId: true },
        distinct: ["userId"],
      });
      rawIds = rows.map((r) => r.userId);
    }
    return Array.from(new Set(rawIds.filter((id) => Boolean(id) && id !== userId)));
  } catch (error) {
    logger.warn({ error, userId }, "Failed to fetch peer user IDs for presence");
    return [];
  }
};

const emitPresenceToPeers = async (
  userId: string,
  isOnline: boolean,
  lastSeen: Date,
  senderSocket?: Socket,
) => {
  if (!io || io.sockets.sockets.size === 0) return;
  const peerIds = await getPeerUserIds(userId);
  if (!io || peerIds.length === 0) return;

  let legacyPayload:
    | { userId: string; isOnline: boolean; lastSeen: string }
    | undefined;

  for (const peerId of peerIds) {
    const uRoom = io.sockets.adapter.rooms.get(userRoom(peerId));
    if (!uRoom) continue;
    for (const socketId of uRoom) {
      if (senderSocket && socketId === senderSocket.id) continue;
      const target = io.sockets.sockets.get(socketId);
      if (!target) continue;
      if (isWireCompactSocket(target)) {
        const userRef = encodeUserRefForSocket(target, userId);
        const tsVal = encodeTsForSocket(target, lastSeen);
        emitWire(
          target,
          WIRE_EVENT.PRESENCE_UPDATE,
          encodeWirePresence(userRef, isOnline, tsVal),
        );
      } else {
        legacyPayload ??= {
          userId,
          isOnline,
          lastSeen: lastSeen.toISOString(),
        };
        target.emit("presence:update", legacyPayload);
      }
    }
  }
};

const emitTypingToRoom = (
  chatId: string,
  userId: string,
  legacyEvent: "typing:start" | "typing:stop",
  wireEvent: typeof WIRE_EVENT.TYPING_START | typeof WIRE_EVENT.TYPING_STOP,
  senderSocket: Socket,
) => {
  if (!io) return;
  const roomSockets = io.sockets.adapter.rooms.get(chatRoom(chatId));
  if (!roomSockets) return;

  let chatB64: string | undefined;
  let legacyPayload: { chatId: string; userId: string } | undefined;

  for (const socketId of roomSockets) {
    if (socketId === senderSocket.id) continue;
    const target = io.sockets.sockets.get(socketId);
    if (!target) continue;
    if (isWireCompactSocket(target)) {
      const alias = getChatAlias(target, chatId);
      const chatRef = alias !== undefined ? alias : (chatB64 ??= uuidToB64(chatId));
      const userRef = encodeUserRefForSocket(target, userId);
      emitWire(target, wireEvent, [chatRef, userRef]);
    } else {
      legacyPayload ??= { chatId, userId };
      target.emit(legacyEvent, legacyPayload);
    }
  }
};

export const attachSocketServer = (server: HttpServer) => {
  io = new Server(server, {
    parser: hybridServerParser,
    cors: {
      origin: allowedOrigins,
      credentials: true,
    },
    perMessageDeflate: false,
    pingInterval: 60_000,
    pingTimeout: 20_000,
  });

  server.once("close", () => {
    for (const timer of offlineTimers.values()) clearTimeout(timer);
    offlineTimers.clear();
    onlineSocketCounts.clear();
    clearSocketLimits();
  });

  io.use((socket, next) => {
    try {
      const cookies = parseCookie(socket.handshake.headers.cookie ?? "");
      const token = cookies[ACCESS_COOKIE];
      if (!token) throw new Error("Missing auth cookie");
      socket.data.user = verifyAccessToken(token);
      next();
    } catch {
      next(new Error("Authentication required"));
    }
  });

  io.on("connection", (socket) => {
    const user = socket.data.user as Session;
    trackSessionSocket(socket, user);
    socket.use(([event, ...args], next) => {
      const action = exceededSocketLimit(user.id, event);
      if (action) refuseOverLimit(socket, action, args.at(-1));
      else next();
    });
    const authW = socket.handshake.auth?.w;
    const queryW = socket.handshake.query?.w;
    const wireVersion =
      authW === WIRE_BINARY_VERSION ||
      authW === String(WIRE_BINARY_VERSION) ||
      queryW === String(WIRE_BINARY_VERSION)
        ? WIRE_BINARY_VERSION
        : authW === WIRE_VERSION ||
            authW === String(WIRE_VERSION) ||
            queryW === String(WIRE_VERSION)
          ? WIRE_VERSION
          : 1;
    const isCompact = wireVersion >= WIRE_VERSION;
    socket.data.wireVersion = wireVersion;
    if (isCompact) {
      socket.data.t0Ms = Date.now();
      socket.data.t0Sent = false;
    }

    socket.join(userRoom(user.id));

    // Register all event listeners synchronously before any async I/O so immediate emits are never dropped
    if (isCompact) {
      socket.on(WIRE_EVENT.CHAT_JOIN, async (payload, ack) => {
        try {
          const rawRef = Array.isArray(payload) ? payload[0] : payload;
          if (typeof rawRef !== "string") throw new Error("Invalid chatId");
          const chatId = b64ToUuid(rawRef);
          chatIdSchema.parse({ chatId });
          await assertChatMember(chatId, user.id);
          socket.join(chatRoom(chatId));
          joinedChats(socket).add(chatId);
          if (typeof ack === "function") {
            const aliasId = getOrCreateChatAlias(socket, chatId);
            const newMembers: WireUserPair[] = [];
            try {
              if (typeof getChatMemberIds === "function") {
                const memberIds = await getChatMemberIds(chatId);
                for (const memberId of memberIds) {
                  const { alias, isNew } = registerUserAlias(socket, memberId);
                  if (isNew) newMembers.push([alias, uuidToB64(memberId)]);
                }
              }
            } catch {
              // Fallback: user aliases will self-define on first event
            }

            let joinAck: WireJoinAck;
            if (!socket.data.t0Sent) {
              socket.data.t0Sent = true;
              const t0Ms = socket.data.t0Ms as number;
              joinAck =
                newMembers.length > 0
                  ? [1, aliasId, t0Ms, newMembers]
                  : [1, aliasId, t0Ms];
            } else {
              joinAck =
                newMembers.length > 0 ? [1, aliasId, newMembers] : [1, aliasId];
            }
            sendWireAck(socket, ack, W3_ACK_SUBTYPE.CJ, joinAck);
          }
        } catch {
          sendWireAck(socket, ack, W3_ACK_SUBTYPE.CJ, [0, "Unable to join chat"]);
        }
      });

      socket.on(WIRE_EVENT.CHAT_LEAVE, (payload) => {
        const rawRef = Array.isArray(payload) ? payload[0] : payload;
        const chatId = resolveChatRef(socket, rawRef);
        if (!chatId || !chatIdSchema.safeParse({ chatId }).success) return;
        socket.leave(chatRoom(chatId));
        joinedChats(socket).delete(chatId);
      });

      const handleWireTyping = (
        legacyEvent: "typing:start" | "typing:stop",
        wireEvent: typeof WIRE_EVENT.TYPING_START | typeof WIRE_EVENT.TYPING_STOP,
        payload: unknown,
      ) => {
        try {
          const rawRef = Array.isArray(payload) ? payload[0] : payload;
          const chatId = resolveChatRef(socket, rawRef);
          if (!chatId) throw new Error("Unknown chat");
          chatIdSchema.parse({ chatId });
          assertJoinedChat(socket, chatId);
          emitTypingToRoom(chatId, user.id, legacyEvent, wireEvent, socket);
        } catch {
          emitWire(socket, WIRE_EVENT.SYNC_NEEDED, "chat-membership");
        }
      };

      socket.on(WIRE_EVENT.TYPING_START, (payload) => {
        handleWireTyping("typing:start", WIRE_EVENT.TYPING_START, payload);
      });

      socket.on(WIRE_EVENT.TYPING_STOP, (payload) => {
        handleWireTyping("typing:stop", WIRE_EVENT.TYPING_STOP, payload);
      });

      const handleWireMessageSend = async (
        payload: unknown,
        ack?: (res: unknown) => void,
      ) => {
        try {
          if (!Array.isArray(payload) || payload.length < 2) {
            throw new Error("Invalid message payload");
          }
          const chatId = resolveChatRef(socket, payload[0]);
          if (!chatId) throw new Error("Unknown chat");
          const rawClientMsgId = payload[2];
          const clientMessageId =
            typeof rawClientMsgId === "string" && rawClientMsgId.length > 0
              ? b64ToUuid(rawClientMsgId)
              : undefined;
          const input = socketTextMessageSchema.parse({
            chatId,
            content: payload[1],
            clientMessageId,
          });
          const { message, memberIds, created } = await sendMessageFast(user.id, input.chatId, {
            content: input.content,
            type: "TEXT",
            clientMessageId: input.clientMessageId,
          });
          if (created) emitMessageCreated(message as WireMessageLike, memberIds, socket);
          if (typeof ack === "function") {
            const t0Ms = socket.data.t0Sent ? socket.data.t0Ms : undefined;
            sendWireAck(
              socket,
              ack,
              W3_ACK_SUBTYPE.MS,
              encodeSendAck(message.id, message.createdAt, message.status, t0Ms),
            );
          }
          emitMessageExtras(message, [user.id]);
        } catch {
          sendWireAck(socket, ack, W3_ACK_SUBTYPE.MS, [0, "Message failed"]);
        }
      };

      socket.on(WIRE_EVENT.MESSAGE_SEND, handleWireMessageSend);
      socket.on(WIRE_EVENT.MESSAGE_NEW, handleWireMessageSend);

      socket.on(WIRE_EVENT.MESSAGE_READ, async (payload, ack) => {
        try {
          const rawRef = Array.isArray(payload) ? payload[0] : payload;
          const chatId = resolveChatRef(socket, rawRef);
          if (!chatId) throw new Error("Unknown chat");
          chatIdSchema.parse({ chatId });
          const readAt = await markChatRead(user.id, chatId);
          emitChatRead(chatId, user.id, readAt, socket);
          sendWireAck(socket, ack, W3_ACK_SUBTYPE.MR, [
            1,
            encodeTsForSocket(socket, readAt),
          ]);
        } catch {
          sendWireAck(socket, ack, W3_ACK_SUBTYPE.MR, [0]);
        }
      });
    } else {
      socket.on("chat:join", async (payload, ack) => {
        try {
          const { chatId } = chatIdSchema.parse(payload);
          await assertChatMember(chatId, user.id);
          socket.join(chatRoom(chatId));
          joinedChats(socket).add(chatId);
          reply(ack, { ok: true });
        } catch {
          reply(ack, { ok: false, message: "Unable to join chat" });
        }
      });

      socket.on("chat:leave", (payload) => {
        const result = chatIdSchema.safeParse(payload);
        if (!result.success) return;
        socket.leave(chatRoom(result.data.chatId));
        joinedChats(socket).delete(result.data.chatId);
      });

      socket.on("typing:start", (payload) => {
        try {
          const { chatId } = chatIdSchema.parse(payload);
          assertJoinedChat(socket, chatId);
          emitTypingToRoom(
            chatId,
            user.id,
            "typing:start",
            WIRE_EVENT.TYPING_START,
            socket,
          );
        } catch {
          socket.emit("sync:needed", { reason: "chat-membership" });
        }
      });

      socket.on("typing:stop", (payload) => {
        try {
          const { chatId } = chatIdSchema.parse(payload);
          assertJoinedChat(socket, chatId);
          emitTypingToRoom(
            chatId,
            user.id,
            "typing:stop",
            WIRE_EVENT.TYPING_STOP,
            socket,
          );
        } catch {
          socket.emit("sync:needed", { reason: "chat-membership" });
        }
      });

      socket.on("message:new", async (payload, ack) => {
        try {
          const input = socketTextMessageSchema.parse(payload);
          const { message, memberIds, created } = await sendMessageFast(user.id, input.chatId, {
            content: input.content,
            type: "TEXT",
            clientMessageId: input.clientMessageId,
          });
          if (created) emitMessageCreated(message as WireMessageLike, memberIds, socket);
          reply(ack, {
            ok: true,
            id: message.id,
            createdAt: message.createdAt,
            status: message.status,
          });
          emitMessageExtras(message, [user.id]);
        } catch {
          reply(ack, { ok: false, message: "Message failed" });
        }
      });

      socket.on("message:read", async (payload, ack) => {
        try {
          const { chatId } = chatIdSchema.parse(payload);
          const readAt = await markChatRead(user.id, chatId);
          emitChatRead(chatId, user.id, readAt, socket);
          reply(ack, { ok: true, readAt });
        } catch {
          reply(ack, { ok: false });
        }
      });
    }

    socket.on("disconnect", () => {
      const nextCount = Math.max(0, (onlineSocketCounts.get(user.id) ?? 1) - 1);
      if (nextCount > 0) {
        onlineSocketCounts.set(user.id, nextCount);
        return;
      }
      onlineSocketCounts.delete(user.id);

      // Debounce offline transition so quick page reloads don't flap DB & broadcasts
      const timer = setTimeout(() => {
        offlineTimers.delete(user.id);
        if ((onlineSocketCounts.get(user.id) ?? 0) > 0) return;
        const lastSeen = new Date();
        void persistPresence(user.id, false, lastSeen);
        void emitPresenceToPeers(user.id, false, lastSeen);
        // An expired sign-in is renewed before reconnecting, which takes longer than a page reload.
      }, socket.data.signInExpired ? 10_000 : 1500);
      offlineTimers.set(user.id, timer);
    });

    // Update presence asynchronously without blocking socket event registration
    const pendingTimer = offlineTimers.get(user.id);
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      offlineTimers.delete(user.id);
    }
    const prevCount = onlineSocketCounts.get(user.id) ?? 0;
    onlineSocketCounts.set(user.id, prevCount + 1);
    if (prevCount === 0) {
      const now = new Date();
      void persistPresence(user.id, true, now);
      if (io && io.sockets.sockets.size > 1) {
        void emitPresenceToPeers(user.id, true, now, socket);
      }
    }
  });

  io.engine.on("connection_error", (error) => {
    logger.warn({ error }, "Socket connection error");
  });

  return io;
};

export const emitMessageCreated = (
  message: WireMessageLike,
  memberIds: string[],
  senderSocket?: Socket,
) => {
  if (!io || !message.chatId) return;
  const chatId = message.chatId;
  const room = chatRoom(chatId);
  const roomSockets = io.sockets.adapter.rooms.get(room);
  let chatB64: string | undefined;

  if (roomSockets) {
    for (const socketId of roomSockets) {
      if (senderSocket && socketId === senderSocket.id) continue;
      const target = io.sockets.sockets.get(socketId);
      if (!target) continue;
      if (isWireCompactSocket(target)) {
        const alias = getChatAlias(target, chatId);
        const chatRef = alias !== undefined ? alias : (chatB64 ??= uuidToB64(chatId));
        const senderRef = encodeUserRefForSocket(target, message.senderId);
        const tsVal = encodeTsForSocket(target, message.createdAt);
        const targetUser = (target.data as SocketWireData).user;
        const includeClientMsgId =
          Boolean(message.clientMessageId) &&
          (!senderSocket || targetUser?.id === message.senderId);
        emitWire(
          target,
          WIRE_EVENT.MESSAGE_NEW,
          encodeWireMessageNew(message, chatRef, senderRef, tsVal, includeClientMsgId),
        );
      } else {
        target.emit("message:new", message);
      }
    }
  }

  const uniqueMemberIds = Array.from(new Set(memberIds));
  let legacyUpdatedPayload:
    | { chatId: string; lastMessage: WireMessageLike }
    | undefined;

  for (const memberId of uniqueMemberIds) {
    const uRoom = io.sockets.adapter.rooms.get(userRoom(memberId));
    if (!uRoom) continue;
    for (const socketId of uRoom) {
      if (roomSockets?.has(socketId)) continue;
      const target = io.sockets.sockets.get(socketId);
      if (!target) continue;
      if (isWireCompactSocket(target)) {
        const alias = getChatAlias(target, chatId);
        const chatRef = alias !== undefined ? alias : (chatB64 ??= uuidToB64(chatId));
        const senderRef = encodeUserRefForSocket(target, message.senderId);
        const tsVal = encodeTsForSocket(target, message.createdAt);
        emitWire(
          target,
          WIRE_EVENT.CHAT_UPDATED,
          encodeWireChatUpdated(message, chatRef, senderRef, tsVal),
        );
      } else {
        legacyUpdatedPayload ??= { chatId, lastMessage: message };
        target.emit("chat:updated", legacyUpdatedPayload);
      }
    }
  }
};

/** Stops every open device of these users from hearing or typing in a chat they are no longer in. */
export const removeFromChatRoom = (userIds: string[], chatId: string) => {
  if (!io) return;
  for (const userId of userIds) {
    for (const socketId of io.sockets.adapter.rooms.get(userRoom(userId)) ?? []) {
      const target = io.sockets.sockets.get(socketId);
      if (!target) continue;
      target.leave(chatRoom(chatId));
      joinedChats(target).delete(chatId);
    }
  }
};

export type ChatEvent = { type: string; chatId: string; data: unknown };

/** Tells every open device of these users that something in a chat changed. Sent as plain JSON. */
export const emitChatEvent = (userIds: string[], event: ChatEvent) => {
  if (!io || userIds.length === 0) return;
  io.to(userIds.map(userRoom)).emit(WIRE_EVENT.CHAT_EVENT, event);
};

export const MESSAGE_CHANGED = "message:changed";

/**
 * The packed message events and send answers have no room for `ext`, so a message that has one (a reply, or
 * a repeated send of a message edited or deleted since) is followed by this. Send it after them.
 */
export const emitMessageExtras = (message: FormattedMessage, userIds: string[]) => {
  if (!message.ext || !message.chatId) return;
  emitChatEvent(userIds, { type: MESSAGE_CHANGED, chatId: message.chatId, data: message });
};

export const emitChatRead = (
  chatId: string,
  userId: string,
  readAt: string = new Date().toISOString(),
  senderSocket?: Socket,
) => {
  if (!io) return;
  const room = chatRoom(chatId);
  const roomSockets = io.sockets.adapter.rooms.get(room);
  if (!roomSockets) return;

  let chatB64: string | undefined;
  let legacyPayload: { chatId: string; userId: string; readAt: string } | undefined;

  for (const socketId of roomSockets) {
    if (senderSocket && socketId === senderSocket.id) continue;
    const target = io.sockets.sockets.get(socketId);
    if (!target) continue;
    if (isWireCompactSocket(target)) {
      const alias = getChatAlias(target, chatId);
      const chatRef = alias !== undefined ? alias : (chatB64 ??= uuidToB64(chatId));
      const userRef = encodeUserRefForSocket(target, userId);
      const readAtVal = encodeTsForSocket(target, readAt);
      emitWire(target, WIRE_EVENT.MESSAGE_READ, [chatRef, userRef, readAtVal]);
    } else {
      legacyPayload ??= { chatId, userId, readAt };
      target.emit("message:read", legacyPayload);
    }
  }
};
