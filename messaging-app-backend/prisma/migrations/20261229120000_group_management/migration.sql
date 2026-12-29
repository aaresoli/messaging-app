ALTER TABLE "ChatMember"
  ADD COLUMN "pinned" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "muted" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "archived" BOOLEAN NOT NULL DEFAULT false;

-- Nothing used the role until now, so give every group exactly one owner: the longest-standing
-- owner if it has one, otherwise the longest-standing member.
UPDATE "ChatMember" AS cm
SET "role" = CASE WHEN ranked.position = 1 THEN 'OWNER' ELSE 'MEMBER' END::"ChatMemberRole"
FROM (
  SELECT m.id, row_number() OVER (
    PARTITION BY m."chatId"
    ORDER BY (m."role" = 'OWNER') DESC, m."joinedAt", m.id
  ) AS position
  FROM "ChatMember" m
  JOIN "Chat" c ON c.id = m."chatId"
  WHERE c."isGroup"
) AS ranked
WHERE cm.id = ranked.id
  AND (cm."role" = 'OWNER') <> (ranked.position = 1);

-- The first migration made these two refuse the delete, but the schema says it takes the messages along.
-- Without this, a chat that has messages cannot be deleted.
ALTER TABLE "Message"
  DROP CONSTRAINT IF EXISTS "Message_chatId_fkey",
  DROP CONSTRAINT IF EXISTS "Message_senderId_fkey";
ALTER TABLE "Message"
  ADD CONSTRAINT "Message_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "Chat"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "Message_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
