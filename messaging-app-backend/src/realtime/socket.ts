import type { Server as HttpServer } from "node:http";
import { parse as parseCookie } from "cookie";
import { Server, type Socket } from "socket.io";
import { ACCESS_COOKIE, verifyAccessToken } from "../auth/tokens.js";
import { allowedOrigins } from "../config/env.js";
import { logger } from "../config/logger.js";
import { pool, prisma } from "../db/prisma.js";
import { chatIdSchema, socketTextMessageSchema } from "../schemas.js";
import { invalidateUserProfile } from "../services/cache.js";
import {
  assertChatMember,
  markChatRead,
  sendMessageFast,
} from "../services/chat.service.js";

let io: Server | null = null;
const onlineSocketCounts = new Map<string, number>();
const offlineTimers = new Map<string, ReturnType<typeof setTimeout>>();

const chatRoom = (chatId: string) => `chat:${chatId}`;
const userRoom = (userId: string) => `user:${userId}`;

const joinedChats = (socket: { data: { joinedChatIds?: Set<string> } }) => {
  if (!socket.data.joinedChatIds) socket.data.joinedChatIds = new Set();
  return socket.data.joinedChatIds;
};

const assertJoinedChat = (
  socket: { data: { joinedChatIds?: Set<string> } },
  chatId: string,
) => {
  if (!joinedChats(socket).has(chatId)) throw new Error("Not joined to chat");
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

export const attachSocketServer = (server: HttpServer) => {
  io = new Server(server, {
    cors: {
      origin: allowedOrigins,
      credentials: true,
    },
    perMessageDeflate: {
      threshold: 512,
    },
    pingInterval: 25_000,
    pingTimeout: 20_000,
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
    const user = socket.data.user as { id: string; email: string };
    socket.join(userRoom(user.id));

    // Register all event listeners synchronously before any async I/O so immediate emits are never dropped
    socket.on("chat:join", async (payload, ack) => {
      try {
        const { chatId } = chatIdSchema.parse(payload);
        await assertChatMember(chatId, user.id);
        socket.join(chatRoom(chatId));
        joinedChats(socket).add(chatId);
        ack?.({ ok: true });
      } catch {
        ack?.({ ok: false, message: "Unable to join chat" });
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
        socket
          .to(chatRoom(chatId))
          .emit("typing:start", { chatId, userId: user.id });
      } catch {
        socket.emit("sync:needed", { reason: "chat-membership" });
      }
    });

    socket.on("typing:stop", (payload) => {
      try {
        const { chatId } = chatIdSchema.parse(payload);
        assertJoinedChat(socket, chatId);
        socket
          .to(chatRoom(chatId))
          .emit("typing:stop", { chatId, userId: user.id });
      } catch {
        socket.emit("sync:needed", { reason: "chat-membership" });
      }
    });

    socket.on("message:new", async (payload, ack) => {
      try {
        const input = socketTextMessageSchema.parse(payload);
        const { message, memberIds } = await sendMessageFast(user.id, input.chatId, {
          content: input.content,
          type: "TEXT",
          clientMessageId: input.clientMessageId,
        });
        emitMessageCreated(message as any, memberIds, socket);
        ack?.({
          ok: true,
          id: message.id,
          createdAt: message.createdAt,
          status: message.status,
        });
      } catch {
        ack?.({ ok: false, message: "Message failed" });
      }
    });

    socket.on("message:read", async (payload, ack) => {
      try {
        const { chatId } = chatIdSchema.parse(payload);
        const readAt = await markChatRead(user.id, chatId);
        emitChatRead(chatId, user.id, readAt, socket);
        ack?.({ ok: true, readAt });
      } catch {
        ack?.({ ok: false });
      }
    });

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
        io?.emit("presence:update", {
          userId: user.id,
          isOnline: false,
          lastSeen: lastSeen.toISOString(),
        });
      }, 1500);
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
      socket.broadcast.emit("presence:update", {
        userId: user.id,
        isOnline: true,
        lastSeen: now.toISOString(),
      });
    }
  });

  io.engine.on("connection_error", (error) => {
    logger.warn({ error }, "Socket connection error");
  });

  return io;
};

export const emitMessageCreated = (
  message: {
    id: string;
    chatId?: string;
    senderId: string;
    clientMessageId?: string | null;
    status: string;
  },
  memberIds: string[],
  senderSocket?: Socket,
) => {
  if (!io || !message.chatId) return;
  const room = chatRoom(message.chatId);
  if (senderSocket) {
    senderSocket.to(room).emit("message:new", message);
  } else {
    io.to(room).emit("message:new", message);
  }

  const otherUserRooms = memberIds.map(userRoom);
  if (otherUserRooms.length > 0) {
    io.to(otherUserRooms).except(room).emit("chat:updated", {
      chatId: message.chatId,
      lastMessage: message,
    });
  }
};

export const emitChatRead = (
  chatId: string,
  userId: string,
  readAt: string = new Date().toISOString(),
  senderSocket?: Socket,
) => {
  if (!io) return;
  const room = chatRoom(chatId);
  const payload = { chatId, userId, readAt };
  if (senderSocket) {
    senderSocket.to(room).emit("message:read", payload);
  } else {
    io.to(room).emit("message:read", payload);
  }
};
