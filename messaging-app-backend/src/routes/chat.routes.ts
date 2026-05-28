import { Router } from "express";
import { getCurrentUser, requireAuth } from "../middleware/auth.js";
import { imageUpload } from "../middleware/upload.js";
import {
  directChatSchema,
  groupChatSchema,
  messageSchema,
  messagesQuerySchema
} from "../schemas.js";
import {
  getChatMemberIds,
  getMessages,
  listChats,
  markChatRead,
  sendMessage,
  startDirectChat,
  startGroupChat
} from "../services/chat.service.js";
import { emitChatRead, emitMessageCreated } from "../realtime/socket.js";

export const chatRouter = Router();

chatRouter.use(requireAuth);

chatRouter.get("/chats", async (req, res) => {
  const user = getCurrentUser(req);
  const chats = await listChats(user.id);
  res.json({ chats });
});

chatRouter.post("/chats/direct", async (req, res) => {
  const user = getCurrentUser(req);
  const input = directChatSchema.parse(req.body);
  const chat = await startDirectChat(user.id, input.otherUserId);
  res.status(201).json({ chat });
});

chatRouter.post("/chats/group", async (req, res) => {
  const user = getCurrentUser(req);
  const input = groupChatSchema.parse(req.body);
  const chat = await startGroupChat(user.id, input.name, input.memberIds);
  res.status(201).json({ chat });
});

chatRouter.get("/chats/:chatId/messages", async (req, res) => {
  const user = getCurrentUser(req);
  const query = messagesQuerySchema.parse(req.query);
  const chatId = String(req.params.chatId);
  const result = await getMessages(user.id, chatId, query);
  res.json(result);
});

chatRouter.post("/chats/:chatId/messages", imageUpload.single("image"), async (req, res) => {
  const user = getCurrentUser(req);
  const chatId = String(req.params.chatId);
  const input = messageSchema.parse(req.body);
  const message = await sendMessage(user.id, chatId, {
    content: input.content,
    type: input.type,
    clientMessageId: input.clientMessageId,
    file: req.file
  });
  const memberIds = await getChatMemberIds(chatId);
  emitMessageCreated(message, memberIds);
  res.status(201).json({ message });
});

chatRouter.post("/chats/:chatId/read", async (req, res) => {
  const user = getCurrentUser(req);
  const chatId = String(req.params.chatId);
  await markChatRead(user.id, chatId);
  emitChatRead(chatId, user.id);
  res.status(204).send();
});
