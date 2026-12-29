import { Router } from "express";
import { getCurrentUser, requireAuth } from "../middleware/auth.js";
import { sendWire3 } from "../middleware/compress.js";
import { imageUpload } from "../middleware/upload.js";
import {
  directChatSchema,
  groupChatSchema,
  messageSchema,
  messagesQuerySchema,
} from "../schemas.js";
import {
  getMessages,
  listChats,
  markChatRead,
  sendMessageFast,
  startDirectChat,
  startGroupChat,
} from "../services/chat.service.js";
import { getMessageWindow, messageWindowSchema } from "../services/messageWindow.service.js";
import {
  emitChatEvent,
  emitChatRead,
  emitMessageCreated,
  emitMessageExtras,
} from "../realtime/socket.js";
import { encodeWireChats, encodeWireMessages, wantsWireV2, wantsWireV3 } from "../wire/httpWire.js";
import { encodeWire3Chats, encodeWire3MessageAck, encodeWire3Messages } from "../wire/httpWire3.js";

export const chatRouter = Router();

chatRouter.use(requireAuth);

chatRouter.get("/chats", async (req, res) => {
  const user = getCurrentUser(req);
  const result = await listChats(user.id);
  if (wantsWireV3(req.headers)) {
    return sendWire3(req, res, encodeWire3Chats(result));
  }
  if (wantsWireV2(req.headers)) {
    res.setHeader("X-Wire", "2");
    return res.json(encodeWireChats(result));
  }
  res.json(result);
});

chatRouter.post("/chats/direct", async (req, res) => {
  const user = getCurrentUser(req);
  const input = directChatSchema.parse(req.body);
  const result = await startDirectChat(user.id, input.otherUserId);
  res.status(201).json(result);
});

chatRouter.post("/chats/group", async (req, res) => {
  const user = getCurrentUser(req);
  const input = groupChatSchema.parse(req.body);
  const result = await startGroupChat(user.id, input.name, input.memberIds);
  emitChatEvent(result.chat.memberIds, { type: "chat:added", chatId: result.chat.id, data: null });
  res.status(201).json(result);
});

chatRouter.get("/chats/:chatId/messages", async (req, res) => {
  const user = getCurrentUser(req);
  if (req.query.around !== undefined || req.query.after !== undefined) {
    const window = messageWindowSchema.parse(req.query);
    return res.json(await getMessageWindow(user.id, String(req.params.chatId), window));
  }
  const query = messagesQuerySchema.parse(req.query);
  const chatId = String(req.params.chatId);
  const omitSenders = req.query.senders === "0" || req.query.omitSenders === "1";
  const result = await getMessages(user.id, chatId, { ...query, omitSenders });
  if (wantsWireV3(req.headers)) {
    return sendWire3(req, res, encodeWire3Messages(result));
  }
  if (wantsWireV2(req.headers)) {
    res.setHeader("X-Wire", "2");
    return res.json(encodeWireMessages(result));
  }
  res.json(result);
});

chatRouter.post(
  "/chats/:chatId/messages",
  imageUpload.single("image"),
  async (req, res) => {
    const user = getCurrentUser(req);
    const chatId = String(req.params.chatId);
    const input = messageSchema.parse(req.body);
    const { message, memberIds, created } = await sendMessageFast(user.id, chatId, {
      content: input.content,
      type: input.type,
      clientMessageId: input.clientMessageId,
      replyToId: input.replyToId,
      file: req.file,
    });
    if (created) emitMessageCreated(message, memberIds);
    emitMessageExtras(message, created ? memberIds : [user.id]);
    if (wantsWireV3(req.headers)) {
      res.status(201);
      return sendWire3(req, res, encodeWire3MessageAck(message));
    }
    res.status(201).json({ message });
  },
);

chatRouter.post("/chats/:chatId/read", async (req, res) => {
  const user = getCurrentUser(req);
  const chatId = String(req.params.chatId);
  const readAt = await markChatRead(user.id, chatId);
  emitChatRead(chatId, user.id, readAt);
  res.status(204).send();
});
