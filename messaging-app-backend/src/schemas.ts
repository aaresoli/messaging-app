import { z } from "zod";

export const registerSchema = z.object({
  firstName: z.string().trim().min(1).max(40),
  lastName: z.string().trim().min(1).max(40),
  email: z
    .string()
    .trim()
    .email()
    .max(255)
    .transform((value) => value.toLowerCase()),
  password: z.string().min(8).max(128),
});

export const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .email()
    .transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(128),
});

export const directChatSchema = z.object({
  otherUserId: z.string().uuid(),
});

export const groupChatSchema = z.object({
  name: z.string().trim().min(1).max(40),
  memberIds: z.array(z.string().uuid()).min(1).max(49),
});

export const messageSchema = z.object({
  content: z.string().trim().max(4000).optional(),
  type: z.enum(["TEXT", "IMAGE"]).default("TEXT"),
  clientMessageId: z.string().trim().min(1).max(100).optional(),
  replyToId: z.string().uuid().optional(),
});

export const messagesQuerySchema = z.object({
  cursor: z
    .string()
    .regex(/^(\d+_[0-9a-f-]{36}|[0-9a-f-]{36})$/i, "Invalid cursor")
    .optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
});

export const aboutSchema = z.object({
  about: z.string().trim().max(160),
});

export const chatIdSchema = z.object({
  chatId: z.string().uuid(),
});

export const socketTextMessageSchema = z.object({
  chatId: z.string().uuid(),
  content: z.string().trim().min(1).max(4000),
  clientMessageId: z.string().trim().min(1).max(100).optional(),
});
