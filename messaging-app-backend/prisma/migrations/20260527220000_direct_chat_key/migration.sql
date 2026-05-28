ALTER TABLE "Chat" ADD COLUMN "directKey" TEXT;

UPDATE "Chat" AS c
SET "directKey" = direct_members."directKey"
FROM (
  SELECT
    "chatId",
    string_agg("userId", ':' ORDER BY "userId") AS "directKey",
    count(*) AS member_count
  FROM "ChatMember"
  GROUP BY "chatId"
) AS direct_members
WHERE c.id = direct_members."chatId"
  AND c."isGroup" = false
  AND direct_members.member_count = 2;

CREATE UNIQUE INDEX "Chat_directKey_key" ON "Chat"("directKey");
