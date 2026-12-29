import { Router } from "express";
import { z } from "zod";
import { getCurrentUser, requireAuth } from "../middleware/auth.js";
import { emitChatEvent, removeFromChatRoom } from "../realtime/socket.js";
import { chatIdSchema, groupChatSchema } from "../schemas.js";
import {
  addGroupMembers,
  getGroup,
  leaveGroup,
  removeGroupMember,
  renameGroup,
  transferGroup,
  updateChatSettings,
  type GroupChange,
} from "../services/group.service.js";

const renameSchema = groupChatSchema.pick({ name: true });
const addMembersSchema = groupChatSchema.pick({ memberIds: true });
const memberSchema = z.object({ userId: z.string().uuid() });
const settingsSchema = z
  .object({
    pinned: z.boolean().optional(),
    muted: z.boolean().optional(),
    archived: z.boolean().optional(),
  })
  .refine((value) => Object.values(value).some((item) => item !== undefined), "Nothing to change")
  .refine((value) => !(value.pinned && value.archived), "A chat cannot be both pinned and archived");

/** Tells everyone concerned. A removed member is cut off before anyone hears about it. */
const announce = (chatId: string, { group, addedIds, removedIds }: GroupChange) => {
  removeFromChatRoom(removedIds, chatId);
  emitChatEvent(removedIds, { type: "chat:removed", chatId, data: null });
  if (!group) return;
  const added = new Set(addedIds);
  emitChatEvent(
    group.members.map((member) => member.userId).filter((id) => !added.has(id)),
    { type: "group:updated", chatId, data: group },
  );
  emitChatEvent(addedIds, { type: "chat:added", chatId, data: null });
};

export const groupRouter = Router();

groupRouter.use(requireAuth);

groupRouter.get("/chats/:chatId/members", async (req, res) => {
  const { chatId } = chatIdSchema.parse(req.params);
  res.json(await getGroup(getCurrentUser(req).id, chatId));
});

groupRouter.patch("/chats/:chatId", async (req, res) => {
  const { chatId } = chatIdSchema.parse(req.params);
  const { name } = renameSchema.parse(req.body);
  announce(chatId, await renameGroup(getCurrentUser(req).id, chatId, name));
  res.status(204).send();
});

groupRouter.post("/chats/:chatId/members", async (req, res) => {
  const { chatId } = chatIdSchema.parse(req.params);
  const { memberIds } = addMembersSchema.parse(req.body);
  announce(chatId, await addGroupMembers(getCurrentUser(req).id, chatId, memberIds));
  res.status(204).send();
});

groupRouter.delete("/chats/:chatId/members/:userId", async (req, res) => {
  const { chatId } = chatIdSchema.parse(req.params);
  const { userId } = memberSchema.parse(req.params);
  announce(chatId, await removeGroupMember(getCurrentUser(req).id, chatId, userId));
  res.status(204).send();
});

groupRouter.post("/chats/:chatId/owner", async (req, res) => {
  const { chatId } = chatIdSchema.parse(req.params);
  const { userId } = memberSchema.parse(req.body);
  announce(chatId, await transferGroup(getCurrentUser(req).id, chatId, userId));
  res.status(204).send();
});

groupRouter.post("/chats/:chatId/leave", async (req, res) => {
  const { chatId } = chatIdSchema.parse(req.params);
  announce(chatId, await leaveGroup(getCurrentUser(req).id, chatId));
  res.status(204).send();
});

groupRouter.patch("/chats/:chatId/settings", async (req, res) => {
  const { chatId } = chatIdSchema.parse(req.params);
  const user = getCurrentUser(req);
  const settings = await updateChatSettings(user.id, chatId, settingsSchema.parse(req.body));
  emitChatEvent([user.id], { type: "chat:settings", chatId, data: settings });
  res.status(204).send();
});
