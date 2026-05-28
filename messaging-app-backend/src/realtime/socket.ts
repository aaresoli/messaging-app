import type { Server as HttpServer } from "node:http";
import { parse as parseCookie } from "cookie";
import { Server } from "socket.io";
import { ACCESS_COOKIE, verifyAccessToken } from "../auth/tokens.js";
import { allowedOrigins } from "../config/env.js";
import { logger } from "../config/logger.js";
import { prisma } from "../db/prisma.js";
import { chatIdSchema, socketTextMessageSchema } from "../schemas.js";
import {
  assertChatMember,
  getChatMemberIds,
  markChatRead,
  sendMessage,
} from "../services/chat.service.js";

let io: Server | null = null;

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

export const attachSocketServer = (server: HttpServer) => {
  io = new Server(server, {
    cors: {
      origin: allowedOrigins,
      credentials: true,
    },
    connectionStateRecovery: {
      maxDisconnectionDuration: 2 * 60 * 1000,
    },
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

  io.on("connection", async (socket) => {
    const user = socket.data.user as { id: string; email: string };
    socket.join(userRoom(user.id));

    await prisma.user.update({
      where: { id: user.id },
      data: { isOnline: true, lastSeen: new Date() },
    });
    io?.emit("presence:update", {
      userId: user.id,
      isOnline: true,
      lastSeen: new Date(),
    });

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
        const message = await sendMessage(user.id, input.chatId, {
          content: input.content,
          type: "TEXT",
          clientMessageId: input.clientMessageId,
        });
        const memberIds = await getChatMemberIds(input.chatId);
        emitMessageCreated(message, memberIds);
        ack?.({ ok: true, message });
      } catch {
        ack?.({ ok: false, message: "Message failed" });
      }
    });

    socket.on("message:read", async (payload, ack) => {
      try {
        const { chatId } = chatIdSchema.parse(payload);
        await markChatRead(user.id, chatId);
        emitChatRead(chatId, user.id);
        ack?.({ ok: true });
      } catch {
        ack?.({ ok: false });
      }
    });

    socket.on("disconnect", async () => {
      const sockets = await io?.in(userRoom(user.id)).fetchSockets();
      if (sockets && sockets.length > 0) return;

      const lastSeen = new Date();
      await prisma.user.update({
        where: { id: user.id },
        data: { isOnline: false, lastSeen },
      });
      io?.emit("presence:update", {
        userId: user.id,
        isOnline: false,
        lastSeen,
      });
    });
  });

  io.engine.on("connection_error", (error) => {
    logger.warn({ error }, "Socket connection error");
  });

  return io;
};

export const emitMessageCreated = (message: any, memberIds: string[]) => {
  if (!io) return;
  io.to(chatRoom(message.chatId)).emit("message:new", message);
  memberIds.forEach((memberId) => {
    io?.to(userRoom(memberId)).emit("chat:updated", {
      chatId: message.chatId,
      lastMessage: message,
    });
  });
  if (message.clientMessageId) {
    io.to(userRoom(message.senderId)).emit("message:ack", {
      chatId: message.chatId,
      clientMessageId: message.clientMessageId,
      messageId: message.id,
      status: message.status,
    });
  }
};

export const emitChatRead = (chatId: string, userId: string) => {
  io?.to(chatRoom(chatId)).emit("message:read", {
    chatId,
    userId,
    readAt: new Date(),
  });
};
