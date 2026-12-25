import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type net from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import zlib from "node:zlib";
import argon2 from "argon2";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const BACKEND_DIR = path.join(ROOT_DIR, "messaging-app-backend");
const FRONTEND_DIR = path.join(ROOT_DIR, "messaging-app-frontend");
const FRONTEND_DIST_DIR = path.join(FRONTEND_DIR, "dist");

// Force test env BEFORE dynamically importing backend modules so prisma.ts uses globalThis mocks
// and rateLimit/logger run in test mode.
process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = "silent";

const args = new Set(process.argv.slice(2));
const VERBOSE = args.has("--verbose");
const NO_BUILD = args.has("--no-build");
const FORCE_WIRE1 = args.has("--wire1") || args.has("--baseline");
const FORCE_WIRE2 = args.has("--wire2");
const FORCE_WIRE3 = args.has("--wire3");

const hasHttpWire3Module =
  fs.existsSync(path.join(BACKEND_DIR, "src/wire/httpWire3.ts")) ||
  fs.existsSync(path.join(FRONTEND_DIR, "src/lib/httpWire3.ts"));
const hasHttpWire2Module =
  fs.existsSync(path.join(BACKEND_DIR, "src/wire/httpWire.ts")) ||
  fs.existsSync(path.join(FRONTEND_DIR, "src/lib/httpWire.ts"));
const hasSocketWire3Module =
  fs.existsSync(path.join(BACKEND_DIR, "src/realtime/binaryParser.ts")) ||
  fs.existsSync(path.join(FRONTEND_DIR, "src/lib/socketBinaryParser.ts"));
const hasSocketWire2Module =
  fs.existsSync(path.join(BACKEND_DIR, "src/realtime/socketWire.ts")) ||
  fs.existsSync(path.join(FRONTEND_DIR, "src/lib/socketWire.ts"));

const HTTP_WIRE_VERSION: 1 | 2 | 3 = FORCE_WIRE1
  ? 1
  : FORCE_WIRE3
    ? 3
    : FORCE_WIRE2
      ? 2
      : hasHttpWire3Module
        ? 3
        : hasHttpWire2Module
          ? 2
          : 1;
const SOCKET_WIRE_VERSION: 1 | 2 | 3 = FORCE_WIRE1
  ? 1
  : FORCE_WIRE2
    ? 2
    : FORCE_WIRE3
      ? hasSocketWire3Module
        ? 3
        : 2
      : hasSocketWire3Module
        ? 3
        : hasSocketWire2Module
          ? 2
          : 1;
const HTTP_WIRE2 = HTTP_WIRE_VERSION >= 2;
const SOCKET_WIRE2 = SOCKET_WIRE_VERSION >= 2;
const WIRE_MODE: "baseline" | "wire2" | "wire3" =
  HTTP_WIRE_VERSION === 3 || SOCKET_WIRE_VERSION === 3
    ? "wire3"
    : HTTP_WIRE2 || SOCKET_WIRE2
      ? "wire2"
      : "baseline";

const logVerbose = (...parts: unknown[]) => {
  if (VERBOSE) console.error("[wire-bench]", ...parts);
};

// ---------------------------------------------------------------------------
// Deterministic Fixture Dataset (20 users, 10 chats, 65 messages/chat)
// ---------------------------------------------------------------------------

function detUuid(tag: string): string {
  const hash = crypto.createHash("sha256").update(tag).digest("hex");
  const p1 = hash.slice(0, 8);
  const p2 = hash.slice(8, 12);
  const p3 = `4${hash.slice(13, 16)}`;
  const variantNibble = (8 + (parseInt(hash[16], 16) % 4)).toString(16);
  const p4 = `${variantNibble}${hash.slice(17, 20)}`;
  const p5 = hash.slice(20, 32);
  return `${p1}-${p2}-${p3}-${p4}-${p5}`;
}

const BASE_TIME_MS = Date.parse("2026-05-27T12:00:00.000Z");

type FixtureUser = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  avatar: string | null;
  about: string | null;
  isOnline: boolean;
  lastSeen: Date;
  passwordHash: string;
  passwordAlgorithm: "argon2id";
};

type FixtureMessage = {
  id: string;
  chatId: string;
  senderId: string;
  content: string;
  type: "TEXT" | "IMAGE";
  status: "SENT" | "DELIVERED" | "READ";
  clientMessageId: string | null;
  createdAt: Date;
  mediaUrl: string | null;
  mediaPublicId: string | null;
  mediaMimeType: string | null;
  mediaSize: number | null;
};

type FixtureChatMember = {
  chatId: string;
  userId: string;
  role: "OWNER" | "MEMBER";
  unreadCount: number;
  lastReadAt: Date | null;
};

type FixtureChat = {
  id: string;
  name: string | null;
  isGroup: boolean;
  directKey: string | null;
  lastMessageAt: Date;
  members: FixtureChatMember[];
  messages: FixtureMessage[];
};

const USER_PROFILES: Array<[string, string, string | null]> = [
  ["Alex", "Reed", "Frontend engineer, tea fan, biking after work"],
  ["Jamie", "Cox", "Backend engineer, gaming, weekend hikes"],
  ["Taylor", "Hill", "Product designer exploring typography and systems"],
  ["Casey", "Park", "Distributed systems and observability enthusiast"],
  ["Jordan", "Gray", "Mobile engineer working on offline sync"],
  ["Riley", "Black", null],
  ["Morgan", "Blue", "DevOps lead, coffee roaster on weekends"],
  ["Avery", "Chen", "Full-stack developer, open source contributor"],
  ["Quinn", "Patel", "Security researcher and Rust tinkerer"],
  ["Skyler", "Brooks", null],
  ["Dakota", "Rivera", "Data platform engineer, trail runner"],
  ["Rowan", "Kim", "Design systems and accessibility advocate"],
  ["Sage", "Foster", "QA automation lead and board game collector"],
  ["Emery", "Diaz", null],
  ["Hayden", "Ross", "Release engineering and CI speedups"],
  ["Finley", "Cruz", "API performance and database internals"],
  ["Blake", "Morales", "Realtime media & WebRTC engineer"],
  ["Reese", "Bennett", null],
  ["Cameron", "Ward", "Technical writer and docs maintainer"],
  ["Drew", "Sullivan", "Infrastructure reliability and Linux tooling"],
];

const MESSAGE_TEMPLATES = [
  "Morning! Did the overnight integration build finish cleanly on staging?",
  "Yep, all 42 test suites passed and p99 latency dropped by 18ms after the index change.",
  "Nice. Can you share the flamegraph from the latest load test run before standup?",
  "Sure, uploading the summary right after I rebase onto main.",
  "Also noticed the websocket reconnect backoff feels much smoother on flaky Wi-Fi now.",
  "Agreed, debouncing offline presence updates stopped the status flicker during tab switches.",
  "Let's double-check the cursor pagination edge case when two messages share a millisecond timestamp.",
  "We added the composite (timestamp, id) keyset filter yesterday so ties stay strictly ordered.",
  "Perfect. Are we keeping the default page limit at 30 messages per request?",
  "Yes, 30 gives plenty of scroll buffer without inflating initial payload size.",
  "Heads up: design updated the compact avatar spacing for 36px rows in the sidebar.",
  "Looks crisp! I verified mobile breakpoints at 375px and desktop at 1440px.",
  "Quick question about CSRF token rotation — does bootstrap refresh it transparently?",
  "Only if the existing cookie is missing or invalid; otherwise it reuses the valid signed token.",
  "Got it, that avoids unnecessary Set-Cookie headers on repeat page loads.",
  "Lunch around 12:30? Thinking about grabbing ramen down the street.",
  "Count me in! Just finishing up one code review comment first.",
  "Sounds good, ping me in this thread whenever you are ready to head out.",
  "Just merged the schema cleanup PR — no migrations needed for existing rows.",
  "Awesome, I'll pull latest and run the smoke check locally in a minute.",
];

async function createFixtureStore() {
  const passwordHash = await argon2.hash("pass123", { type: argon2.argon2id });

  const users: FixtureUser[] = USER_PROFILES.map(([firstName, lastName, about], i) => {
    const idx = i + 1;
    const avatar =
      i % 5 === 4
        ? null
        : i % 2 === 0
          ? `https://res.cloudinary.com/demo-messaging/image/upload/v1716800000/user_avatars/avatar_${idx}.jpg`
          : `https://api.dicebear.com/9.x/personas/svg?seed=${firstName}-${lastName}&backgroundColor=b6e3f4,c0aede,d1d4f9`;
    return {
      id: detUuid(`user-${idx}`),
      firstName,
      lastName,
      email: `user${idx}@example.com`,
      avatar,
      about,
      isOnline: i % 3 === 0,
      lastSeen: new Date(BASE_TIME_MS - idx * 7 * 60_000),
      passwordHash,
      passwordAlgorithm: "argon2id",
    };
  });

  // 10 chats, all involving user1 (users[0]), spanning all 20 users:
  // chat 0: group [user1, user2, user3] ("Core Team") -> user1 & user2 join in Socket.IO, user3 is unjoined member
  // chat 1..6: direct [user1, user5..user10]
  // chat 7: group [user1, user11..user15] ("Product Room")
  // chat 8: group [user1, user16..user20] ("Engineering Sync")
  // chat 9: direct [user1, user4] -> user4 shares ONLY chat9 with user1 (not in chat0 with user2/user3)
  const chatSpecs: Array<{ name: string | null; isGroup: boolean; memberIndices: number[]; unreadForUser1: number }> = [
    { name: "Core Team", isGroup: true, memberIndices: [0, 1, 2], unreadForUser1: 2 },
    { name: null, isGroup: false, memberIndices: [0, 4], unreadForUser1: 0 },
    { name: null, isGroup: false, memberIndices: [0, 5], unreadForUser1: 1 },
    { name: null, isGroup: false, memberIndices: [0, 6], unreadForUser1: 0 },
    { name: null, isGroup: false, memberIndices: [0, 7], unreadForUser1: 3 },
    { name: null, isGroup: false, memberIndices: [0, 8], unreadForUser1: 0 },
    { name: null, isGroup: false, memberIndices: [0, 9], unreadForUser1: 0 },
    { name: "Product Room", isGroup: true, memberIndices: [0, 10, 11, 12, 13, 14], unreadForUser1: 1 },
    { name: "Engineering Sync", isGroup: true, memberIndices: [0, 15, 16, 17, 18, 19], unreadForUser1: 0 },
    { name: null, isGroup: false, memberIndices: [0, 3], unreadForUser1: 0 },
  ];

  const MESSAGES_PER_CHAT = 65;
  let generatedMsgSeq = 0;

  const chats: FixtureChat[] = chatSpecs.map((spec, cIdx) => {
    const chatId = detUuid(`chat-${cIdx + 1}`);
    const memberIds = spec.memberIndices.map((uIdx) => users[uIdx].id);
    const directKey = !spec.isGroup && memberIds.length === 2 ? [...memberIds].sort().join(":") : null;

    const messages: FixtureMessage[] = [];
    for (let mIdx = 0; mIdx < MESSAGES_PER_CHAT; mIdx++) {
      const senderId = memberIds[mIdx % memberIds.length];
      const msgTime = new Date(
        BASE_TIME_MS - cIdx * 60_000 - (MESSAGES_PER_CHAT - 1 - mIdx) * 5 * 60_000,
      );
      const baseText = MESSAGE_TEMPLATES[(cIdx * 7 + mIdx) % MESSAGE_TEMPLATES.length];
      messages.push({
        id: detUuid(`chat-${cIdx + 1}-msg-${mIdx + 1}`),
        chatId,
        senderId,
        content: `${baseText} (#${mIdx + 1})`,
        type: "TEXT",
        status: mIdx < MESSAGES_PER_CHAT - 5 ? "READ" : "SENT",
        clientMessageId: null,
        createdAt: msgTime,
        mediaUrl: null,
        mediaPublicId: null,
        mediaMimeType: null,
        mediaSize: null,
      });
    }

    const lastMessageAt = messages[messages.length - 1].createdAt;
    const members: FixtureChatMember[] = memberIds.map((userId, mIdx) => ({
      chatId,
      userId,
      role: mIdx === 0 ? "OWNER" : "MEMBER",
      unreadCount: mIdx === 0 ? spec.unreadForUser1 : 0,
      lastReadAt: new Date(BASE_TIME_MS - 3_600_000),
    }));

    return {
      id: chatId,
      name: spec.name,
      isGroup: spec.isGroup,
      directKey,
      lastMessageAt,
      members,
      messages,
    };
  });

  const usersById = new Map(users.map((u) => [u.id, u]));
  const usersByEmail = new Map(users.map((u) => [u.email, u]));
  const chatsById = new Map(chats.map((c) => [c.id, c]));

  const nextMsgUuid = () => {
    generatedMsgSeq += 1;
    return detUuid(`live-msg-${generatedMsgSeq}`);
  };

  const toPoolUser = (u: FixtureUser) => ({
    id: u.id,
    firstName: u.firstName,
    lastName: u.lastName,
    email: u.email,
    avatar: u.avatar,
    about: u.about,
    isOnline: u.isOnline,
    lastSeen: u.lastSeen.toISOString(),
  });

  const toPoolMsg = (m: FixtureMessage, includeChatId = false) => ({
    id: m.id,
    ...(includeChatId ? { chatId: m.chatId } : {}),
    senderId: m.senderId,
    content: m.content,
    type: m.type,
    status: m.status,
    ...(m.clientMessageId ? { clientMessageId: m.clientMessageId } : {}),
    createdAt: m.createdAt.toISOString(),
    mediaUrl: m.mediaUrl,
    mediaMimeType: m.mediaMimeType,
    mediaSize: m.mediaSize,
  });

  const buildChatsAndUsersJson = (userId: string) => {
    const myChats = chats
      .filter((c) => c.members.some((m) => m.userId === userId))
      .sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime());

    const distinctUserIds = new Set<string>();
    const chats_json = myChats.map((c) => {
      const myMember = c.members.find((m) => m.userId === userId)!;
      const memberIds = c.members.map((m) => {
        distinctUserIds.add(m.userId);
        return m.userId;
      });
      const sortedMsgs = [...c.messages].sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
      );
      const last = sortedMsgs[0] ?? null;
      return {
        id: c.id,
        name: c.name,
        isGroup: c.isGroup,
        lastMessageAt: c.lastMessageAt.toISOString(),
        unreadCount: myMember.unreadCount,
        memberIds,
        lastMessage: last ? toPoolMsg(last, false) : null,
      };
    });

    const users_json = Array.from(distinctUserIds).map((uid) => {
      const u = usersById.get(uid)!;
      return {
        id: u.id,
        firstName: u.firstName,
        lastName: u.lastName,
        avatar: u.avatar,
        isOnline: u.isOnline,
        lastSeen: u.lastSeen.toISOString(),
      };
    });

    return { myChats, chats_json, users_json };
  };

  const getSortedChatMessages = (chatId: string) => {
    const chat = chatsById.get(chatId);
    if (!chat) return [];
    return [...chat.messages].sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
    );
  };

  const mockPool = {
    async query(sql: string, params: unknown[] = []) {
      const norm = sql.replace(/\s+/g, " ").trim();

      // 1. Health / SELECT 1
      if (/^SELECT 1$/i.test(norm)) {
        return { rows: [{ "?column?": 1 }], rowCount: 1 };
      }

      // 2. sendMessageFast CTE (INSERT INTO "Message") — must precede ChatMember/Message SELECT checks
      if (norm.includes('INSERT INTO "Message"')) {
        const [
          chatIdRaw,
          userIdRaw,
          contentRaw,
          typeRaw,
          clientMessageIdRaw,
          mediaUrlRaw,
          mediaPublicIdRaw,
          mediaMimeTypeRaw,
          mediaSizeRaw,
          nowIsoRaw,
        ] = params;
        const chatId = String(chatIdRaw);
        const userId = String(userIdRaw);
        const clientMessageId = clientMessageIdRaw ? String(clientMessageIdRaw) : null;
        const chat = chatsById.get(chatId);
        const sender = usersById.get(userId);
        const isMember = Boolean(chat && chat.members.some((m) => m.userId === userId));

        if (!chat || !sender || !isMember) {
          return {
            rows: [{ is_member: false, created: false, member_ids: [], msg: null, sender: null }],
            rowCount: 1,
          };
        }

        const existing = clientMessageId
          ? chat.messages.find(
              (m) => m.senderId === userId && m.clientMessageId === clientMessageId,
            )
          : undefined;

        let created = false;
        let msg = existing;
        if (!msg) {
          created = true;
          const createdAt = nowIsoRaw ? new Date(String(nowIsoRaw)) : new Date();
          msg = {
            id: nextMsgUuid(),
            chatId,
            senderId: userId,
            content: String(contentRaw ?? ""),
            type: (typeRaw === "IMAGE" ? "IMAGE" : "TEXT"),
            status: "SENT",
            clientMessageId,
            createdAt,
            mediaUrl: mediaUrlRaw ? String(mediaUrlRaw) : null,
            mediaPublicId: mediaPublicIdRaw ? String(mediaPublicIdRaw) : null,
            mediaMimeType: mediaMimeTypeRaw ? String(mediaMimeTypeRaw) : null,
            mediaSize: typeof mediaSizeRaw === "number" ? mediaSizeRaw : null,
          };
          chat.messages.push(msg);
          chat.lastMessageAt = createdAt;
          for (const member of chat.members) {
            if (member.userId !== userId) member.unreadCount += 1;
          }
        }

        return {
          rows: [
            {
              is_member: true,
              created,
              member_ids: chat.members.map((m) => m.userId),
              msg: {
                ...toPoolMsg(msg, true),
                clientMessageId: msg.clientMessageId,
              },
              sender: {
                id: sender.id,
                firstName: sender.firstName,
                lastName: sender.lastName,
                avatar: sender.avatar,
              },
            },
          ],
          rowCount: 1,
        };
      }

      // 3. getBootstrapChatsAndMessages (WITH my_chats ... top_msgs)
      if (norm.includes("WITH my_chats AS") && norm.includes("top_msgs")) {
        const userId = String(params[0]);
        const { myChats, chats_json, users_json } = buildChatsAndUsersJson(userId);
        const topChat = myChats[0];
        const top_messages = topChat
          ? getSortedChatMessages(topChat.id)
              .slice(0, 31)
              .map((m) => toPoolMsg(m, false))
          : null;
        return { rows: [{ chats_json, users_json, top_messages }], rowCount: 1 };
      }

      // 4. listChats (WITH my_chats AS ... without top_msgs)
      if (norm.includes("WITH my_chats AS")) {
        const userId = String(params[0]);
        const { chats_json, users_json } = buildChatsAndUsersJson(userId);
        return { rows: [{ chats_json, users_json }], rowCount: 1 };
      }

      // 5. markChatRead
      if (norm.includes('UPDATE "ChatMember"') && norm.includes('"unreadCount" = 0')) {
        const chatId = String(params[0]);
        const userId = String(params[1]);
        const nowIso = String(params[2] ?? new Date().toISOString());
        const chat = chatsById.get(chatId);
        const member = chat?.members.find((m) => m.userId === userId);
        if (!member) return { rowCount: 0, rows: [] };
        member.unreadCount = 0;
        member.lastReadAt = new Date(nowIso);
        return { rowCount: 1, rows: [] };
      }

      // 6. persistPresence
      if (norm.includes('UPDATE "User"') && norm.includes('"isOnline"')) {
        const userId = String(params[0]);
        const isOnline = Boolean(params[1]);
        const lastSeen = params[2] ? new Date(String(params[2])) : new Date();
        const user = usersById.get(userId);
        if (user) {
          user.isOnline = isOnline;
          user.lastSeen = lastSeen;
        }
        return { rowCount: user ? 1 : 0, rows: [] };
      }

      // 7. getUserById
      if (norm.includes('FROM "User"') && norm.includes("WHERE id = $1")) {
        const u = usersById.get(String(params[0]));
        return { rows: u ? [toPoolUser(u)] : [], rowCount: u ? 1 : 0 };
      }

      // 8. listUsers
      if (norm.includes('FROM "User"') && norm.includes("WHERE id <> $1")) {
        const curId = String(params[0]);
        const list = users
          .filter((u) => u.id !== curId)
          .sort((a, b) => a.firstName.localeCompare(b.firstName) || a.lastName.localeCompare(b.lastName))
          .map((u) => ({
            id: u.id,
            firstName: u.firstName,
            lastName: u.lastName,
            avatar: u.avatar,
            about: u.about,
            isOnline: u.isOnline,
            lastSeen: u.lastSeen.toISOString(),
          }));
        return { rows: list, rowCount: list.length };
      }

      // 9. getMessages sender lookup: WHERE id = ANY($1::text[])
      if (norm.includes('FROM "User"') && norm.includes("ANY($1")) {
        const ids = Array.isArray(params[0]) ? params[0].map(String) : [];
        const rows = ids
          .map((id) => usersById.get(id))
          .filter((u): u is FixtureUser => Boolean(u))
          .map((u) => ({
            id: u.id,
            firstName: u.firstName,
            lastName: u.lastName,
            avatar: u.avatar,
          }));
        return { rows, rowCount: rows.length };
      }

      // 10. Scoped presence peer lookup on ChatMember (DISTINCT / <>)
      if (
        norm.includes('FROM "ChatMember"') &&
        (norm.includes("DISTINCT") || norm.includes("<>") || norm.includes("!="))
      ) {
        const userId = String(params[0]);
        const peers = new Set<string>();
        for (const c of chats) {
          if (c.members.some((m) => m.userId === userId)) {
            for (const m of c.members) {
              if (m.userId !== userId) peers.add(m.userId);
            }
          }
        }
        const rows = Array.from(peers).map((uid) => ({ userId: uid }));
        return { rows, rowCount: rows.length };
      }

      // 11. getChatMemberIds
      if (norm.includes('FROM "ChatMember"') && norm.includes('WHERE "chatId" = $1')) {
        const chat = chatsById.get(String(params[0]));
        const rows = chat ? chat.members.map((m) => ({ userId: m.userId })) : [];
        return { rows, rowCount: rows.length };
      }

      // 12. getMessages
      if (norm.includes('FROM "Message" m') && norm.includes('WHERE m."chatId" = $1')) {
        const chatId = String(params[0]);
        let sorted = getSortedChatMessages(chatId);
        let take = 31;

        if (params.length === 4) {
          // Composite keyset cursor: [chatId, tsIso, id, take]
          const cursorMs = Date.parse(String(params[1]));
          const cursorId = String(params[2]);
          take = Number(params[3]);
          sorted = sorted.filter((m) => {
            const ms = m.createdAt.getTime();
            return ms < cursorMs || (ms === cursorMs && m.id < cursorId);
          });
        } else if (params.length === 3) {
          // Legacy UUID cursor: [chatId, cursorId, take]
          const cursorId = String(params[1]);
          take = Number(params[2]);
          const idx = sorted.findIndex((m) => m.id === cursorId);
          if (idx >= 0) sorted = sorted.slice(idx + 1);
        } else if (params.length === 2) {
          take = Number(params[1]);
        }

        const page = sorted.slice(0, take).map((m) => toPoolMsg(m, false));
        return { rows: page, rowCount: page.length };
      }

      throw new Error(`Unhandled mockPool.query SQL: ${norm}`);
    },
    async end() {},
  };

  const mockPrisma: any = {
    $pool: mockPool,
    $queryRaw: async () => [{ "?column?": 1 }],
    $disconnect: async () => {},
    user: {
      findUnique: async ({ where }: { where: { id?: string; email?: string } }) => {
        if (where.id) return usersById.get(where.id) ?? null;
        if (where.email) return usersByEmail.get(where.email) ?? null;
        return null;
      },
      findMany: async ({ where }: { where?: { id?: { not?: string; in?: string[] } } } = {}) => {
        let list = [...users];
        if (where?.id?.not) list = list.filter((u) => u.id !== where.id!.not);
        if (where?.id?.in) list = list.filter((u) => where.id!.in!.includes(u.id));
        return list.sort(
          (a, b) => a.firstName.localeCompare(b.firstName) || a.lastName.localeCompare(b.lastName),
        );
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<FixtureUser> }) => {
        const u = usersById.get(where.id);
        if (!u) throw new Error("User not found");
        Object.assign(u, data);
        return u;
      },
    },
    chatMember: {
      findMany: async ({ where }: { where?: { chatId?: string; userId?: string } } = {}) => {
        const out: FixtureChatMember[] = [];
        for (const c of chats) {
          if (where?.chatId && c.id !== where.chatId) continue;
          for (const m of c.members) {
            if (where?.userId && m.userId !== where.userId) continue;
            out.push(m);
          }
        }
        return out;
      },
      findUnique: async ({
        where,
      }: {
        where: { chatId_userId?: { chatId: string; userId: string } };
      }) => {
        if (!where.chatId_userId) return null;
        const c = chatsById.get(where.chatId_userId.chatId);
        return c?.members.find((m) => m.userId === where.chatId_userId!.userId) ?? null;
      },
      update: async ({
        where,
        data,
      }: {
        where: { chatId_userId: { chatId: string; userId: string } };
        data: Partial<FixtureChatMember>;
      }) => {
        const c = chatsById.get(where.chatId_userId.chatId);
        const m = c?.members.find((x) => x.userId === where.chatId_userId.userId);
        if (!m) throw new Error("Not member");
        Object.assign(m, data);
        return m;
      },
    },
    chat: {
      findMany: async ({ where }: { where?: { members?: { some?: { userId?: string } } } } = {}) => {
        const uid = where?.members?.some?.userId;
        const matched = uid
          ? chats.filter((c) => c.members.some((m) => m.userId === uid))
          : [...chats];
        return matched
          .sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime())
          .map((c) => {
            const sorted = getSortedChatMessages(c.id);
            const last = sorted[0];
            return {
              ...c,
              members: c.members.map((m) => ({ ...m, user: usersById.get(m.userId)! })),
              messages: last ? [{ ...last, sender: usersById.get(last.senderId)! }] : [],
            };
          });
      },
    },
    message: {
      findMany: async ({
        where,
        take = 30,
        skip = 0,
        cursor,
      }: {
        where: { chatId: string };
        take?: number;
        skip?: number;
        cursor?: { id: string };
      }) => {
        let sorted = getSortedChatMessages(where.chatId);
        if (cursor?.id) {
          const idx = sorted.findIndex((m) => m.id === cursor.id);
          if (idx >= 0) sorted = sorted.slice(idx + skip);
        }
        return sorted.slice(0, take).map((m) => ({
          ...m,
          sender: usersById.get(m.senderId)!,
        }));
      },
    },
  };

  return { users, chats, mockPool, mockPrisma };
}

// ---------------------------------------------------------------------------
// Static Frontend Asset Measurement
// ---------------------------------------------------------------------------

type StaticFileStat = {
  path: string;
  type: string;
  raw: number;
  gzip: number;
  brotli: number;
};

const COMPRESSIBLE_EXTS = new Set([".html", ".css", ".js", ".mjs", ".svg", ".json", ".txt", ".xml"]);

function measureBufferSizes(relPath: string, buf: Buffer): StaticFileStat {
  const ext = path.extname(relPath).toLowerCase();
  const raw = buf.length;
  if (!COMPRESSIBLE_EXTS.has(ext)) {
    return { path: relPath, type: ext.slice(1) || "bin", raw, gzip: raw, brotli: raw };
  }
  const gzip = zlib.gzipSync(buf, { level: 9 }).length;
  const brotli = zlib.brotliCompressSync(buf, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
    },
  }).length;
  return { path: relPath, type: ext.slice(1) || "text", raw, gzip, brotli };
}

function collectDistFilesRecursive(dir: string, baseDir: string, out: string[]) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectDistFilesRecursive(full, baseDir, out);
    } else if (
      !entry.name.endsWith(".gz") &&
      !entry.name.endsWith(".br") &&
      !entry.name.endsWith(".map")
    ) {
      out.push(path.relative(baseDir, full));
    }
  }
}

function measureStaticFrontend() {
  if (!NO_BUILD || !fs.existsSync(path.join(FRONTEND_DIST_DIR, "index.html"))) {
    logVerbose("Building messaging-app-frontend...");
    execFileSync("npm", ["run", "build", "--workspace", "messaging-app-frontend"], {
      cwd: ROOT_DIR,
      stdio: VERBOSE ? "inherit" : "pipe",
      env: { ...process.env, NODE_ENV: "production" },
      // On Windows npm is a .cmd file, which only starts through a shell.
      shell: process.platform === "win32",
    });
  }

  const indexHtmlPath = path.join(FRONTEND_DIST_DIR, "index.html");
  const indexHtml = fs.readFileSync(indexHtmlPath, "utf8");

  // Extract initial cold-load assets referenced by index.html (HTML + CSS + initial JS + favicon)
  const initialRefs = new Set<string>(["index.html"]);
  const tagAttrRegex = /<(?:script|link)\b[^>]*(?:src|href)=["']([^"']+)["'][^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = tagAttrRegex.exec(indexHtml)) !== null) {
    const ref = match[1];
    if (!ref || ref.startsWith("data:") || ref.startsWith("http://") || ref.startsWith("https://")) {
      continue;
    }
    const normalized = ref.replace(/^\/+/, "");
    if (fs.existsSync(path.join(FRONTEND_DIST_DIR, normalized))) {
      initialRefs.add(normalized);
    }
  }

  const files: StaticFileStat[] = [];
  for (const relPath of Array.from(initialRefs).sort()) {
    const buf = fs.readFileSync(path.join(FRONTEND_DIST_DIR, relPath));
    files.push(measureBufferSizes(relPath, buf));
  }

  const allRelPaths: string[] = [];
  collectDistFilesRecursive(FRONTEND_DIST_DIR, FRONTEND_DIST_DIR, allRelPaths);
  allRelPaths.sort();
  const allFiles = allRelPaths.map((relPath) =>
    measureBufferSizes(relPath, fs.readFileSync(path.join(FRONTEND_DIST_DIR, relPath))),
  );

  const sumStats = (list: StaticFileStat[]) => ({
    raw: list.reduce((acc, f) => acc + f.raw, 0),
    gzip: list.reduce((acc, f) => acc + f.gzip, 0),
    brotli: list.reduce((acc, f) => acc + f.brotli, 0),
    fileCount: list.length,
    files: list,
  });

  const initial = sumStats(files);
  const allDist = sumStats(allFiles);
  return {
    ...initial,
    allDist,
  };
}

// ---------------------------------------------------------------------------
// TCP net.Socket Wire Byte Tracker
// ---------------------------------------------------------------------------

function createTcpByteTracker(server: http.Server) {
  const activeSockets = new Set<net.Socket>();
  let closedRead = 0;
  let closedWritten = 0;

  server.on("connection", (socket) => {
    activeSockets.add(socket);
    let lastRead = 0;
    let lastWritten = 0;

    const sync = () => {
      if (socket.bytesRead > lastRead) lastRead = socket.bytesRead;
      if (socket.bytesWritten > lastWritten) lastWritten = socket.bytesWritten;
    };

    socket.on("data", sync);
    socket.on("drain", sync);
    socket.on("close", () => {
      sync();
      closedRead += lastRead;
      closedWritten += lastWritten;
      activeSockets.delete(socket);
    });
  });

  return {
    snapshot() {
      let read = closedRead;
      let written = closedWritten;
      for (const s of activeSockets) {
        read += s.bytesRead;
        written += s.bytesWritten;
      }
      return { read, written };
    },
    destroyAllActive() {
      for (const s of activeSockets) {
        s.destroy();
      }
    },
  };
}

// ---------------------------------------------------------------------------
// HTTP Session Client (with RFC 6265 Cookie Jar, CSRF, Compression, ETag 304)
// ---------------------------------------------------------------------------

type StoredCookie = {
  name: string;
  value: string;
  path: string;
  expiresAt: number | null;
};

class BrowserCookieJar {
  private readonly cookies = new Map<string, StoredCookie>();

  ingest(setCookieHeaders: string | string[] | undefined) {
    if (!setCookieHeaders) return;
    const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
    for (const raw of list) {
      const parts = raw.split(";").map((p) => p.trim());
      const [nameVal, ...attrs] = parts;
      const eqIdx = nameVal.indexOf("=");
      if (eqIdx <= 0) continue;
      const name = nameVal.slice(0, eqIdx).trim();
      const value = nameVal.slice(eqIdx + 1).trim();

      let cookiePath = "/";
      let expiresAt: number | null = null;
      for (const attr of attrs) {
        const aEq = attr.indexOf("=");
        const k = (aEq >= 0 ? attr.slice(0, aEq) : attr).trim().toLowerCase();
        const v = aEq >= 0 ? attr.slice(aEq + 1).trim() : "";
        if (k === "path" && v) cookiePath = v;
        if (k === "max-age") {
          const secs = Number(v);
          if (Number.isFinite(secs)) expiresAt = Date.now() + secs * 1000;
        }
        if (k === "expires" && expiresAt === null) {
          const parsed = Date.parse(v);
          if (Number.isFinite(parsed)) expiresAt = parsed;
        }
      }

      const key = `${name}@${cookiePath}`;
      if (!value || (expiresAt !== null && expiresAt <= Date.now())) {
        this.cookies.delete(key);
      } else {
        this.cookies.set(key, { name, value, path: cookiePath, expiresAt });
      }
    }
  }

  getHeaderForPath(reqPath: string): string | null {
    const cleanPath = reqPath.split("?")[0] || "/";
    const now = Date.now();
    const matched: StoredCookie[] = [];
    for (const [key, c] of this.cookies) {
      if (c.expiresAt !== null && c.expiresAt <= now) {
        this.cookies.delete(key);
        continue;
      }
      const pathMatch =
        c.path === "/" ||
        cleanPath === c.path ||
        cleanPath.startsWith(c.path.endsWith("/") ? c.path : `${c.path}/`);
      if (pathMatch) matched.push(c);
    }
    if (matched.length === 0) return null;
    // Longer path first (RFC 6265)
    matched.sort((a, b) => b.path.length - a.path.length);
    return matched.map((c) => `${c.name}=${c.value}`).join("; ");
  }

  getValue(name: string, reqPath = "/"): string | undefined {
    const header = this.getHeaderForPath(reqPath);
    if (!header) return undefined;
    for (const pair of header.split("; ")) {
      const idx = pair.indexOf("=");
      if (idx > 0 && pair.slice(0, idx) === name) {
        return pair.slice(idx + 1);
      }
    }
    return undefined;
  }
}

const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

function computeRawHttpResponseHeaderBytes(res: http.IncomingMessage): number {
  let headerStr = `HTTP/${res.httpVersion} ${res.statusCode ?? 0} ${res.statusMessage ?? ""}\r\n`;
  for (let i = 0; i < res.rawHeaders.length; i += 2) {
    headerStr += `${res.rawHeaders[i]}: ${res.rawHeaders[i + 1]}\r\n`;
  }
  headerStr += "\r\n";
  return Buffer.byteLength(headerStr, "latin1");
}

function decompressBody(buf: Buffer, encoding: string | undefined): Buffer {
  if (!buf.length || !encoding) return buf;
  if (encoding === "br") return zlib.brotliDecompressSync(buf);
  if (encoding === "gzip") return zlib.gunzipSync(buf);
  if (encoding === "deflate") return zlib.inflateSync(buf);
  return buf;
}

type HttpStepResult = {
  method: string;
  path: string;
  status: number;
  encoding: string;
  etag: string | null;
  tx: number;
  txHeaders: number;
  txBody: number;
  rx: number;
  rxHeaders: number;
  rxBody: number;
  rxUncompressedBody: number;
};

async function runHttpWorkload(
  port: number,
  tracker: ReturnType<typeof createTcpByteTracker>,
  chatId: string,
  csrfCookieName: string,
  decodeWire2Fn: ((payload: any) => any) | null,
  decodeWire3Fn: ((bytes: Uint8Array) => any) | null,
) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const jar = new BrowserCookieJar();
  const breakdown: Record<string, HttpStepResult> = {};

  const requestStep = async (
    stepName: string,
    method: string,
    reqPath: string,
    opts: { body?: unknown; extraHeaders?: Record<string, string> } = {},
  ) => {
    const headers: Record<string, string> = {
      "accept-encoding": "br, gzip, deflate",
      ...(HTTP_WIRE_VERSION === 3
        ? { "x-wire": "3" }
        : HTTP_WIRE_VERSION === 2
          ? { "x-wire": "2" }
          : {}),
      ...opts.extraHeaders,
    };

    const cookieHeader = jar.getHeaderForPath(reqPath);
    if (cookieHeader) headers["cookie"] = cookieHeader;

    let bodyBuf = Buffer.alloc(0);
    if (opts.body !== undefined) {
      bodyBuf = Buffer.from(JSON.stringify(opts.body), "utf8");
      headers["content-type"] = "application/json";
      headers["content-length"] = String(bodyBuf.length);
    }

    if (!["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())) {
      const csrf = jar.getValue(csrfCookieName, reqPath);
      if (csrf) headers["x-csrf-token"] = decodeURIComponent(csrf);
    }

    const before = tracker.snapshot();

    const response = await new Promise<{
      status: number;
      rawHeaderBytes: number;
      rawBody: Buffer;
      headers: http.IncomingHttpHeaders;
    }>((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port,
          method,
          path: reqPath,
          agent,
          headers,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            resolve({
              status: res.statusCode ?? 0,
              rawHeaderBytes: computeRawHttpResponseHeaderBytes(res),
              rawBody: Buffer.concat(chunks),
              headers: res.headers,
            });
          });
        },
      );
      req.on("error", reject);
      if (bodyBuf.length > 0) req.write(bodyBuf);
      req.end();
    });

    jar.ingest(response.headers["set-cookie"]);
    await settle(5);
    const after = tracker.snapshot();

    const tx = after.read - before.read;
    const rx = after.written - before.written;
    const txBody = bodyBuf.length;
    const txHeaders = Math.max(0, tx - txBody);
    const encoding = String(response.headers["content-encoding"] ?? "identity");
    const etag = typeof response.headers.etag === "string" ? response.headers.etag : null;
    const decompressed = decompressBody(response.rawBody, response.headers["content-encoding"]);

    breakdown[stepName] = {
      method,
      path: reqPath,
      status: response.status,
      encoding,
      etag,
      tx,
      txHeaders,
      txBody,
      rx,
      rxHeaders: response.rawHeaderBytes,
      rxBody: response.rawBody.length,
      rxUncompressedBody: decompressed.length,
    };

    let parsed: any = null;
    const contentType = String(response.headers["content-type"] ?? "");
    if (
      decompressed.length > 0 &&
      HTTP_WIRE_VERSION >= 3 &&
      decodeWire3Fn &&
      (contentType.includes("application/x-w3") || response.headers["x-wire"] === "3")
    ) {
      parsed = decodeWire3Fn(
        new Uint8Array(decompressed.buffer, decompressed.byteOffset, decompressed.byteLength),
      );
    } else if (decompressed.length > 0 && contentType.includes("application/json")) {
      parsed = JSON.parse(decompressed.toString("utf8"));
      if (HTTP_WIRE2 && decodeWire2Fn && (response.headers["x-wire"] === "2" || parsed?.w === 2)) {
        try {
          parsed = decodeWire2Fn(parsed);
        } catch {
          // keep raw parsed if endpoint returned standard JSON
        }
      }
    }

    return { status: response.status, etag, data: parsed };
  };

  const sessionStart = tracker.snapshot();

  // 1. Initial unauthenticated bootstrap (obtains CSRF cookie)
  await requestStep("bootstrapUnauth", "GET", "/api/auth/bootstrap");

  // 2. Login
  const loginRes = await requestStep("login", "POST", "/api/auth/login", {
    body: { email: "user1@example.com", password: "pass123" },
  });
  if (loginRes.status !== 200) {
    throw new Error(`Login failed with status ${loginRes.status}`);
  }

  // 3. Authenticated bootstrap (cold + conditional 304)
  const bootCold = await requestStep("bootstrapCold", "GET", "/api/auth/bootstrap");
  if (bootCold.etag) {
    await requestStep("bootstrapWarm304", "GET", "/api/auth/bootstrap", {
      extraHeaders: { "if-none-match": bootCold.etag },
    });
  }

  // 4. GET /api/chats (cold + conditional 304)
  const chatsCold = await requestStep("chatsCold", "GET", "/api/chats");
  if (chatsCold.etag) {
    await requestStep("chatsWarm304", "GET", "/api/chats", {
      extraHeaders: { "if-none-match": chatsCold.etag },
    });
  }

  // 5. GET /api/chats/:chatId/messages?limit=30 (page 1 + conditional 304 + page 2)
  const sendersParam = HTTP_WIRE2 ? "&senders=0" : "";
  const msgPage1 = await requestStep(
    "messagesPage1",
    "GET",
    `/api/chats/${chatId}/messages?limit=30${sendersParam}`,
  );
  if (msgPage1.etag) {
    await requestStep(
      "messagesPage1Warm304",
      "GET",
      `/api/chats/${chatId}/messages?limit=30${sendersParam}`,
      { extraHeaders: { "if-none-match": msgPage1.etag } },
    );
  }
  const nextCursor: string | null =
    msgPage1.data?.nextCursor ?? msgPage1.data?.nc ?? msgPage1.data?.cursor ?? null;
  if (!nextCursor) {
    throw new Error("Expected nextCursor on messages page 1");
  }
  await requestStep(
    "messagesPage2",
    "GET",
    `/api/chats/${chatId}/messages?limit=30${sendersParam}&cursor=${encodeURIComponent(nextCursor)}`,
  );

  // 6. GET /api/users (cold + conditional 304)
  const usersCold = await requestStep("usersCold", "GET", "/api/users");
  if (usersCold.etag) {
    await requestStep("usersWarm304", "GET", "/api/users", {
      extraHeaders: { "if-none-match": usersCold.etag },
    });
  }

  // 7. POST /api/chats/:chatId/messages
  const sendMsgRes = await requestStep("sendMessage", "POST", `/api/chats/${chatId}/messages`, {
    body: {
      content: "Deploying the wire-byte benchmark verification pass now",
      type: "TEXT",
      clientMessageId: detUuid("http-bench-msg-1"),
    },
  });
  if (sendMsgRes.status !== 201) {
    throw new Error(`sendMessage failed with status ${sendMsgRes.status}`);
  }

  // 8. POST /api/chats/:chatId/read
  const readRes = await requestStep("markRead", "POST", `/api/chats/${chatId}/read`);
  if (readRes.status !== 204) {
    throw new Error(`markRead failed with status ${readRes.status}`);
  }

  // 9. POST /api/auth/refresh
  const refreshRes = await requestStep("refresh", "POST", "/api/auth/refresh");
  if (refreshRes.status !== 200) {
    throw new Error(`refresh failed with status ${refreshRes.status}`);
  }

  agent.destroy();
  await settle(15);
  tracker.destroyAllActive();
  await settle(10);

  const sessionEnd = tracker.snapshot();
  const tx = sessionEnd.read - sessionStart.read;
  const rx = sessionEnd.written - sessionStart.written;
  const sumTx = Object.values(breakdown).reduce((acc, s) => acc + s.tx, 0);
  const sumRx = Object.values(breakdown).reduce((acc, s) => acc + s.rx, 0);

  return {
    tx,
    rx,
    total: tx + rx,
    unaccountedDelta: {
      tx: tx - sumTx,
      rx: rx - sumRx,
    },
    breakdown,
  };
}

// ---------------------------------------------------------------------------
// Socket.IO Session Workload
// ---------------------------------------------------------------------------

function waitForEvent(
  socket: ClientSocket,
  eventNames: string[],
  predicate: (payload: any) => boolean = () => true,
  timeoutMs = 3000,
): Promise<{ event: string; payload: any }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for socket event [${eventNames.join(", ")}]`));
    }, timeoutMs);

    const handlers = eventNames.map((ev) => {
      const fn = (payload: any) => {
        if (!predicate(payload)) return;
        cleanup();
        resolve({ event: ev, payload });
      };
      socket.on(ev, fn);
      return { ev, fn };
    });

    const cleanup = () => {
      clearTimeout(timer);
      for (const { ev, fn } of handlers) {
        socket.off(ev, fn);
      }
    };
  });
}

async function runSocketWorkload(
  port: number,
  tracker: ReturnType<typeof createTcpByteTracker>,
  users: FixtureUser[],
  chatId: string,
  createAccessToken: (user: { id: string; email: string }) => string,
  accessCookieName: string,
  socketWireCodec: any | null,
  hybridSocketParser: any | null,
) {
  const baseUrl = `http://127.0.0.1:${port}`;

  const connectClient = async (user: FixtureUser) => {
    const token = createAccessToken({ id: user.id, email: user.email });
    const socket = ioClient(baseUrl, {
      transports: ["websocket", "polling"],
      reconnection: false,
      extraHeaders: {
        cookie: `${accessCookieName}=${token}`,
      },
      ...(SOCKET_WIRE_VERSION === 3
        ? {
            ...(hybridSocketParser ? { parser: hybridSocketParser } : {}),
            auth: { w: 3 },
            query: { w: "3" },
          }
        : SOCKET_WIRE_VERSION === 2
          ? { auth: { w: 2 }, query: { w: "2" } }
          : {}),
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Socket connect timeout for ${user.id}`)), 4000);
      socket.once("connect", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once("connect_error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    return socket;
  };

  // Helper to emit with optional wire2 encoding if codec is present
  const joinEvent = SOCKET_WIRE2 && socketWireCodec?.EVENTS?.chatJoin ? socketWireCodec.EVENTS.chatJoin : SOCKET_WIRE2 ? "cj" : "chat:join";
  const typingStartEvent = SOCKET_WIRE2 && socketWireCodec?.EVENTS?.typingStart ? socketWireCodec.EVENTS.typingStart : SOCKET_WIRE2 ? "ts" : "typing:start";
  const typingStopEvent = SOCKET_WIRE2 && socketWireCodec?.EVENTS?.typingStop ? socketWireCodec.EVENTS.typingStop : SOCKET_WIRE2 ? "tp" : "typing:stop";
  const msgSendEvent = SOCKET_WIRE2 && socketWireCodec?.WIRE_EVENT?.MESSAGE_SEND ? socketWireCodec.WIRE_EVENT.MESSAGE_SEND : SOCKET_WIRE2 ? "ms" : "message:new";
  const msgNewEvent = SOCKET_WIRE2 && socketWireCodec?.EVENTS?.messageNew ? socketWireCodec.EVENTS.messageNew : SOCKET_WIRE2 ? "mn" : "message:new";
  const msgReadEvent = SOCKET_WIRE2 && socketWireCodec?.EVENTS?.messageRead ? socketWireCodec.EVENTS.messageRead : SOCKET_WIRE2 ? "mr" : "message:read";
  const chatUpdatedEvent = SOCKET_WIRE2 && socketWireCodec?.EVENTS?.chatUpdated ? socketWireCodec.EVENTS.chatUpdated : SOCKET_WIRE2 ? "cu" : "chat:updated";
  const presenceEvent = SOCKET_WIRE2 && socketWireCodec?.EVENTS?.presenceUpdate ? socketWireCodec.EVENTS.presenceUpdate : SOCKET_WIRE2 ? "pu" : "presence:update";

  const uuidToB64 = (uuid: string): string => {
    if (socketWireCodec?.uuidToB64) return socketWireCodec.uuidToB64(uuid);
    const hex = uuid.replace(/-/g, "");
    return Buffer.from(hex, "hex").toString("base64url");
  };

  const socketSessionStart = tracker.snapshot();

  // Phase 1: Connect 4 users (only user1 & user2 join chat0; user3 is unjoined member of chat0; user4 only shares chat9 with user1)
  const p1Start = tracker.snapshot();
  const s1 = await connectClient(users[0]);
  const s2 = await connectClient(users[1]);
  const s3 = await connectClient(users[2]);
  let s4 = await connectClient(users[3]);

  const chatAliases = new Map<ClientSocket, number>();
  const joinChat = async (sock: ClientSocket) => {
    const payload = SOCKET_WIRE2 ? [uuidToB64(chatId)] : { chatId };
    await new Promise<void>((resolve, reject) => {
      sock.emit(joinEvent, payload, (ack: any) => {
        if (Array.isArray(ack)) {
          if (ack[0] === 0 && typeof ack[1] === "string") {
            reject(new Error(`chat:join failed: ${JSON.stringify(ack)}`));
          } else if (ack[0] === 1 || ack[0] === true) {
            if (typeof ack[1] === "number") chatAliases.set(sock, ack[1]);
            resolve();
          } else if (typeof ack[0] === "number") {
            chatAliases.set(sock, ack[0]);
            resolve();
          } else {
            reject(new Error(`chat:join failed: ${JSON.stringify(ack)}`));
          }
        } else if (ack?.ok) {
          if (typeof ack.alias === "number") chatAliases.set(sock, ack.alias);
          resolve();
        } else {
          reject(new Error(`chat:join failed: ${JSON.stringify(ack)}`));
        }
      });
    });
  };

  await joinChat(s1);
  await joinChat(s2);
  await settle(25);
  const p1End = tracker.snapshot();

  // Phase 2: Send 10 text messages via message:new
  const p2Start = tracker.snapshot();
  const msgPayloads = [
    "Hey team, starting the afternoon sync check-in",
    "Can we verify the message ordering under burst traffic?",
    "Latency looks steady around 4ms over local loopback",
    "Also testing brotli vs raw websocket frame thresholds",
    "Keepalive pings are spaced cleanly to avoid idle chatter",
    "Next let's confirm unread counters increment for offline peers",
    "Read receipts should reset unread count without full chat reload",
    "Typing indicators fire only when the composer transitions state",
    "Presence updates debounce quick browser reloads automatically",
    "Wrapping up the 10-message realtime burst test now!",
  ];

  for (let i = 0; i < 10; i++) {
    const clientMessageId = detUuid(`socket-bench-msg-${i + 1}`);
    const content = msgPayloads[i];
    const s1Target = chatAliases.get(s1) ?? (SOCKET_WIRE2 ? uuidToB64(chatId) : chatId);
    const outPayload = SOCKET_WIRE2
      ? [s1Target, content, uuidToB64(clientMessageId)]
      : { chatId, content, clientMessageId };

    const peerMsgPromise = waitForEvent(s2, [msgNewEvent, "message:new"]);
    const unjoinedUpdatePromise = waitForEvent(s3, [chatUpdatedEvent, "chat:updated"]);
    const ackPromise = new Promise<void>((resolve, reject) => {
      s1.emit(msgSendEvent, outPayload, (ack: any) => {
        const ok = Array.isArray(ack)
          ? ack[0] !== 0 && ack[0] !== false && ack.length > 0
          : Boolean(ack?.ok);
        if (ok) {
          resolve();
        } else {
          reject(new Error(`message:new ack failed: ${JSON.stringify(ack)}`));
        }
      });
    });

    await Promise.all([ackPromise, peerMsgPromise, unjoinedUpdatePromise]);
  }
  await settle(25);
  const p2End = tracker.snapshot();

  // Phase 3: Emit 5 typing:start and 5 typing:stop
  const p3Start = tracker.snapshot();
  for (let i = 0; i < 5; i++) {
    const target = chatAliases.get(s1) ?? (SOCKET_WIRE2 ? uuidToB64(chatId) : chatId);
    const payload = SOCKET_WIRE2 ? target : { chatId };

    const startSeen = waitForEvent(s2, [typingStartEvent, "typing:start"]);
    s1.emit(typingStartEvent, payload);
    await startSeen;

    const stopSeen = waitForEvent(s2, [typingStopEvent, "typing:stop"]);
    s1.emit(typingStopEvent, payload);
    await stopSeen;
  }
  await settle(25);
  const p3End = tracker.snapshot();

  // Phase 4: Emit 3 message:read
  const p4Start = tracker.snapshot();
  for (let i = 0; i < 3; i++) {
    const target = chatAliases.get(s2) ?? (SOCKET_WIRE2 ? uuidToB64(chatId) : chatId);
    const payload = SOCKET_WIRE2 ? target : { chatId };

    const readSeen = waitForEvent(s1, [msgReadEvent, "message:read"]);
    const ackPromise = new Promise<void>((resolve, reject) => {
      s2.emit(msgReadEvent, payload, (ack: any) => {
        const ok = Array.isArray(ack)
          ? ack[0] !== 0 && ack[0] !== false && ack.length > 0
          : Boolean(ack?.ok);
        if (ok) {
          resolve();
        } else {
          reject(new Error(`message:read ack failed: ${JSON.stringify(ack)}`));
        }
      });
    });

    await Promise.all([ackPromise, readSeen]);
  }
  await settle(25);
  const p4End = tracker.snapshot();

  // Phase 5: Disconnect & reconnect user4 to measure presence:update fanout
  // Note: user4 shares chat9 with user1, so user1 ALWAYS receives presence:update
  // (both in baseline global broadcast and in chat-scoped presence optimizations).
  const p5Start = tracker.snapshot();
  let presenceFanoutDelivered = 0;
  const countPresence = () => {
    presenceFanoutDelivered += 1;
  };
  for (const sock of [s1, s2, s3]) {
    sock.on(presenceEvent, countPresence);
    if (presenceEvent !== "presence:update") sock.on("presence:update", countPresence);
  }

  const offlineOnUser1 = waitForEvent(s1, [presenceEvent, "presence:update"], () => true, 3000);
  s4.disconnect();
  await offlineOnUser1;
  await settle(50);

  const onlineOnUser1 = waitForEvent(s1, [presenceEvent, "presence:update"], () => true, 3000);
  s4 = await connectClient(users[3]);
  await onlineOnUser1;
  await settle(50);
  const p5End = tracker.snapshot();

  for (const sock of [s1, s2, s3, s4]) {
    sock.disconnect();
  }
  await settle(20);

  const socketSessionEnd = tracker.snapshot();
  const tx = socketSessionEnd.read - socketSessionStart.read;
  const rx = socketSessionEnd.written - socketSessionStart.written;

  const phaseDelta = (a: { read: number; written: number }, b: { read: number; written: number }) => ({
    tx: b.read - a.read,
    rx: b.written - a.written,
    total: b.read - a.read + (b.written - a.written),
  });

  return {
    tx,
    rx,
    total: tx + rx,
    breakdown: {
      connectAndJoin: {
        ...phaseDelta(p1Start, p1End),
        clients: 4,
        joinedClients: 2,
      },
      messages: {
        ...phaseDelta(p2Start, p2End),
        count: 10,
      },
      typing: {
        ...phaseDelta(p3Start, p3End),
        startCount: 5,
        stopCount: 5,
      },
      readReceipts: {
        ...phaseDelta(p4Start, p4End),
        count: 3,
      },
      presenceFanout: {
        ...phaseDelta(p5Start, p5End),
        deliveredEvents: presenceFanoutDelivered,
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Main Runner
// ---------------------------------------------------------------------------

async function main() {
  const staticBytes = measureStaticFrontend();

  const { users, chats, mockPool, mockPrisma } = await createFixtureStore();
  (globalThis as unknown as { pgPool: unknown; prisma: unknown }).pgPool = mockPool;
  (globalThis as unknown as { pgPool: unknown; prisma: unknown }).prisma = mockPrisma;

  const [{ createApp }, { attachSocketServer }, { ACCESS_COOKIE, createAccessToken }, { CSRF_COOKIE }] =
    await Promise.all([
      import("../messaging-app-backend/src/app.js"),
      import("../messaging-app-backend/src/realtime/socket.js"),
      import("../messaging-app-backend/src/auth/tokens.js"),
      import("../messaging-app-backend/src/auth/csrf.js"),
    ]);

  let decodeHttpWire2: ((payload: any) => any) | null = null;
  const frontendHttpWirePath = path.join(FRONTEND_DIR, "src/lib/httpWire.ts");
  if (HTTP_WIRE2 && fs.existsSync(frontendHttpWirePath)) {
    const mod = (await import(pathToFileURL(frontendHttpWirePath).href)) as Record<string, any>;
    decodeHttpWire2 = mod.decodeWirePayload ?? mod.default ?? null;
  }

  let decodeHttpWire3: ((bytes: Uint8Array) => any) | null = null;
  const frontendHttpWire3Path = path.join(FRONTEND_DIR, "src/lib/httpWire3.ts");
  if (HTTP_WIRE_VERSION >= 3 && fs.existsSync(frontendHttpWire3Path)) {
    const mod = (await import(pathToFileURL(frontendHttpWire3Path).href)) as Record<string, any>;
    decodeHttpWire3 =
      mod.decodeWire3Payload ??
      mod.decodeWire3 ??
      mod.decodeHttpWire3 ??
      mod.decodeWirePayload ??
      Object.values(mod).find((fn): fn is (bytes: Uint8Array) => any => typeof fn === "function") ??
      null;
  }

  let socketWireCodec: any = null;
  if (SOCKET_WIRE2) {
    const backendSocketWirePath = path.join(BACKEND_DIR, "src/realtime/socketWire.ts");
    const frontendSocketWirePath = path.join(FRONTEND_DIR, "src/lib/socketWire.ts");
    if (fs.existsSync(backendSocketWirePath)) {
      socketWireCodec = await import(pathToFileURL(backendSocketWirePath).href);
    } else if (fs.existsSync(frontendSocketWirePath)) {
      socketWireCodec = await import(pathToFileURL(frontendSocketWirePath).href);
    }
  }

  let hybridSocketParser: any = null;
  if (SOCKET_WIRE_VERSION === 3) {
    const backendBinaryParserPath = path.join(BACKEND_DIR, "src/realtime/binaryParser.ts");
    const frontendBinaryParserPath = path.join(FRONTEND_DIR, "src/lib/socketBinaryParser.ts");
    const parserPath = fs.existsSync(backendBinaryParserPath)
      ? backendBinaryParserPath
      : fs.existsSync(frontendBinaryParserPath)
        ? frontendBinaryParserPath
        : null;
    if (parserPath) {
      const mod = (await import(pathToFileURL(parserPath).href)) as Record<string, any>;
      hybridSocketParser =
        mod.hybridSocketParser ??
        mod.clientParser ??
        mod.parser ??
        (typeof mod.createHybridParser === "function" ? mod.createHybridParser() : null) ??
        (mod.Encoder && mod.Decoder ? { Encoder: mod.Encoder, Decoder: mod.Decoder } : null) ??
        mod.default ??
        null;
    }
  }

  const app = createApp();
  const server = http.createServer(app);
  const tracker = createTcpByteTracker(server);

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as net.AddressInfo;

  let httpBytes: Awaited<ReturnType<typeof runHttpWorkload>>;
  let socketBytes: Awaited<ReturnType<typeof runSocketWorkload>>;
  let io: ReturnType<typeof attachSocketServer> | null = null;

  try {
    httpBytes = await runHttpWorkload(
      addr.port,
      tracker,
      chats[0].id,
      CSRF_COOKIE,
      decodeHttpWire2,
      decodeHttpWire3,
    );

    io = attachSocketServer(server);
    socketBytes = await runSocketWorkload(
      addr.port,
      tracker,
      users,
      chats[0].id,
      createAccessToken,
      ACCESS_COOKIE,
      socketWireCodec,
      hybridSocketParser,
    );
  } finally {
    io?.close();
    tracker.destroyAllActive();
    server.close();
  }

  const grandTotalWireBytes = staticBytes.brotli + httpBytes.total + socketBytes.total;

  const summary = {
    wireMode: WIRE_MODE,
    staticBytes,
    httpBytes,
    socketBytes,
    grandTotalWireBytes,
  };

  console.log(JSON.stringify(summary, null, 2));
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
