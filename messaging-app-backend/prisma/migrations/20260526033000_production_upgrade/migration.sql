-- Add explicit membership, message metadata, and safer auth fields without dropping existing data first.
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TYPE "ChatMemberRole" AS ENUM ('OWNER', 'MEMBER');
CREATE TYPE "MessageStatus" AS ENUM ('SENDING', 'SENT', 'DELIVERED', 'READ');

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "passwordAlgorithm" TEXT NOT NULL DEFAULT 'bcrypt';

ALTER TABLE "Message"
  ADD COLUMN IF NOT EXISTS "status" "MessageStatus" NOT NULL DEFAULT 'SENT',
  ADD COLUMN IF NOT EXISTS "clientMessageId" TEXT,
  ADD COLUMN IF NOT EXISTS "mediaUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "mediaPublicId" TEXT,
  ADD COLUMN IF NOT EXISTS "mediaMimeType" TEXT,
  ADD COLUMN IF NOT EXISTS "mediaSize" INTEGER;

ALTER TABLE "Message" ALTER COLUMN "receiverId" DROP NOT NULL;
ALTER TABLE "Message" ALTER COLUMN "read" DROP NOT NULL;

CREATE TABLE IF NOT EXISTS "ChatMember" (
  "id" TEXT NOT NULL,
  "chatId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "role" "ChatMemberRole" NOT NULL DEFAULT 'MEMBER',
  "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastReadAt" TIMESTAMP(3),
  "unreadCount" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "ChatMember_pkey" PRIMARY KEY ("id")
);

INSERT INTO "ChatMember" ("id", "chatId", "userId", "role", "joinedAt")
SELECT gen_random_uuid()::text, "A", "B", 'MEMBER', CURRENT_TIMESTAMP
FROM "_UserChats"
ON CONFLICT DO NOTHING;

UPDATE "ChatMember" cm
SET "role" = 'OWNER'
FROM (
  SELECT "A" AS "chatId", MIN("B") AS "userId"
  FROM "_UserChats"
  GROUP BY "A"
) owners
WHERE cm."chatId" = owners."chatId" AND cm."userId" = owners."userId";

ALTER TABLE "ChatMember"
  ADD CONSTRAINT "ChatMember_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "Chat"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ChatMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE UNIQUE INDEX IF NOT EXISTS "ChatMember_chatId_userId_key" ON "ChatMember"("chatId", "userId");
CREATE INDEX IF NOT EXISTS "ChatMember_userId_unreadCount_idx" ON "ChatMember"("userId", "unreadCount");
CREATE INDEX IF NOT EXISTS "ChatMember_chatId_idx" ON "ChatMember"("chatId");
CREATE INDEX IF NOT EXISTS "Chat_lastMessageAt_idx" ON "Chat"("lastMessageAt");
CREATE INDEX IF NOT EXISTS "Message_chatId_createdAt_id_idx" ON "Message"("chatId", "timestamp", "id");
CREATE INDEX IF NOT EXISTS "Message_senderId_idx" ON "Message"("senderId");
CREATE UNIQUE INDEX IF NOT EXISTS "Message_senderId_clientMessageId_key" ON "Message"("senderId", "clientMessageId");

DROP INDEX IF EXISTS "Chat_name_key";
