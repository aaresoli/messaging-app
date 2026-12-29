import { Router, type Request } from "express";
import { z } from "zod";
import { getCurrentUser, requireAuth } from "../middleware/auth.js";
import { emitChatEvent, MESSAGE_CHANGED } from "../realtime/socket.js";
import {
  REACTION_EMOJI,
  deleteMessage,
  editMessage,
  setReaction,
} from "../services/messageActions.service.js";

const paramsSchema = z.object({ chatId: z.string().uuid(), messageId: z.string().uuid() });
const editSchema = z.object({ content: z.string().trim().min(1).max(4000) });
const reactionSchema = z.object({ emoji: z.enum(REACTION_EMOJI), active: z.boolean() });

const target = (req: Request) => ({
  userId: getCurrentUser(req).id,
  ...paramsSchema.parse(req.params),
});

const announce = ({ message, memberIds, changed }: Awaited<ReturnType<typeof editMessage>>) => {
  if (changed && message.chatId) {
    emitChatEvent(memberIds, { type: MESSAGE_CHANGED, chatId: message.chatId, data: message });
  }
  return { message };
};

export const messageActionsRouter = Router();

const path = "/chats/:chatId/messages/:messageId";

messageActionsRouter.patch(path, requireAuth, async (req, res) => {
  const { userId, chatId, messageId } = target(req);
  const { content } = editSchema.parse(req.body);
  res.json(announce(await editMessage(userId, chatId, messageId, content)));
});

messageActionsRouter.delete(path, requireAuth, async (req, res) => {
  const { userId, chatId, messageId } = target(req);
  res.json(announce(await deleteMessage(userId, chatId, messageId)));
});

// Says what the reaction should become, not "flip it", so a repeated request changes nothing.
messageActionsRouter.put(`${path}/reactions`, requireAuth, async (req, res) => {
  const { userId, chatId, messageId } = target(req);
  const { emoji, active } = reactionSchema.parse(req.body);
  res.json(announce(await setReaction(userId, chatId, messageId, emoji, active)));
});
