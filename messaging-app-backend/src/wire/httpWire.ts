import type { FormattedMessage, UserLike } from "../services/formatters.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const B64_UUID_RE = /^[A-Za-z0-9_-]{22}$/;

const MSG_TYPES = ["TEXT", "IMAGE", "VIDEO", "AUDIO", "FILE"] as const;
const MSG_STATUSES = ["SENT", "DELIVERED", "READ", "SENDING", "FAILED"] as const;

export const uuidToB64 = (id: string): string => {
  if (!UUID_RE.test(id)) return id;
  return Buffer.from(id.replace(/-/g, ""), "hex").toString("base64url");
};

export const b64ToUuid = (s: string): string => {
  if (!B64_UUID_RE.test(s)) return s;
  const hex = Buffer.from(s, "base64url").toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

const toMs = (value: Date | string | number | null | undefined): number | null => {
  if (value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};

const encodeTs = (value: Date | string | number | null | undefined, t0: number): number | null => {
  const ms = toMs(value);
  return ms === null ? null : ms - t0;
};

const packMsgFlags = (type: string, status: string): number => {
  const t = MSG_TYPES.indexOf(type as (typeof MSG_TYPES)[number]);
  const s = MSG_STATUSES.indexOf(status as (typeof MSG_STATUSES)[number]);
  return ((t >= 0 ? t : 0) << 3) | (s >= 0 ? s : 0);
};

export type WireMediaTuple =
  | [string]
  | [string, string | null | 0]
  | [string, string | null | 0, number | null];

export type WireMsgTuple =
  | [string, number | string, string, number | null, number]
  | [string, number | string, string, number | null, number, string]
  | [string, number | string, string, number | null, number, string | 0, WireMediaTuple];

export type WireSlimUserTuple =
  | [string, string, string, 0 | 1, number | null]
  | [string, string, string, 0 | 1, number | null, string];

export type WireListUserTuple =
  | [string, string, string, 0 | 1, number | null]
  | [string, string, string, 0 | 1, number | null, string]
  | [string, string, string, 0 | 1, number | null, string | 0, string];

export type WireSenderTuple =
  | [string, string, string]
  | [string, string, string, string];

export type WireChatTuple =
  | [string, string, 0 | 1, number | null, number, Array<number | string>]
  | [string, string, 0 | 1, number | null, number, Array<number | string>, WireMsgTuple];

export type WireMeTuple =
  | [number, string, string | null]
  | [string, string, string, string, 0 | 1, number | null, string | null, string | null];

export type WireUsersPayload = {
  w: 2;
  k: "u";
  t: number;
  r: WireListUserTuple[];
};

export type WireChatsPayload = {
  w: 2;
  k: "c";
  t: number;
  u: WireSlimUserTuple[];
  c: WireChatTuple[];
};

export type WireMessagesPayload = {
  w: 2;
  k: "m";
  t: number;
  u: Array<WireSenderTuple | string>;
  m: WireMsgTuple[];
  n?: string;
  o?: 1;
};

export type WireBootstrapPayload =
  | {
      w: 2;
      k: "b";
      a: 0;
      csrf: string;
    }
  | {
      w: 2;
      k: "b";
      a: 1;
      csrf: string;
      t: number;
      u: WireSlimUserTuple[];
      c: WireChatTuple[];
      me: WireMeTuple;
      ac?: number | string;
      am?: [WireMsgTuple[]] | [WireMsgTuple[], string];
      xs?: WireSenderTuple[];
    };

export type WirePayload =
  | WireUsersPayload
  | WireChatsPayload
  | WireMessagesPayload
  | WireBootstrapPayload;

type ChatInput = {
  id: string;
  name: string;
  isGroup: boolean;
  lastMessageAt: Date | string;
  unreadCount: number;
  memberIds: string[];
  lastMessage: FormattedMessage | null;
};

type SenderInput = {
  id: string;
  firstName: string;
  lastName: string;
  avatar?: string | null;
};

type MessagesInput = {
  messages: FormattedMessage[];
  senders?: Record<string, unknown>;
  nextCursor: string | null;
};

type BootstrapInput =
  | { authenticated: false; csrfToken: string }
  | {
      authenticated: true;
      csrfToken: string;
      user: UserLike & { email?: string; about?: string | null };
      chats: ChatInput[];
      users: Record<string, unknown>;
      activeChatId: string | null;
      activeMessages: MessagesInput | null;
    };

const encodeMedia = (
  media: NonNullable<FormattedMessage["media"]>,
): WireMediaTuple => {
  const hasMime = media.mimeType !== undefined;
  const hasSize = media.size !== undefined;
  if (!hasMime && !hasSize) return [media.url];
  if (!hasSize) return [media.url, media.mimeType ?? null];
  return [media.url, hasMime ? (media.mimeType ?? null) : 0, media.size ?? null];
};

const encodeMsgTuple = (
  msg: FormattedMessage,
  t0: number,
  userIdxMap: Map<string, number>,
): WireMsgTuple => {
  const idB64 = uuidToB64(msg.id);
  const idx = userIdxMap.get(msg.senderId);
  const senderRef = idx !== undefined ? idx : uuidToB64(msg.senderId);
  const tsDelta = encodeTs(msg.createdAt, t0);
  const flags = packMsgFlags(msg.type, msg.status);

  if (msg.media) {
    return [
      idB64,
      senderRef,
      msg.content,
      tsDelta,
      flags,
      msg.clientMessageId ? msg.clientMessageId : 0,
      encodeMedia(msg.media),
    ];
  }
  if (msg.clientMessageId) {
    return [idB64, senderRef, msg.content, tsDelta, flags, msg.clientMessageId];
  }
  return [idB64, senderRef, msg.content, tsDelta, flags];
};

const encodeSlimUserTuple = (u: UserLike, t0: number): WireSlimUserTuple => {
  const idB64 = uuidToB64(u.id);
  const online: 0 | 1 = u.isOnline ? 1 : 0;
  const lastSeenDelta = encodeTs(u.lastSeen, t0);
  if (u.avatar) {
    return [idB64, u.firstName, u.lastName, online, lastSeenDelta, u.avatar];
  }
  return [idB64, u.firstName, u.lastName, online, lastSeenDelta];
};

const encodeSenderTuple = (u: SenderInput): WireSenderTuple => {
  const idB64 = uuidToB64(u.id);
  if (u.avatar) {
    return [idB64, u.firstName, u.lastName, u.avatar];
  }
  return [idB64, u.firstName, u.lastName];
};

const encodeWireCursor = (cursor: string | null, t0: number): string | undefined => {
  if (!cursor) return undefined;
  const idx = cursor.indexOf("_");
  if (idx === -1) return uuidToB64(cursor);
  const ms = Number(cursor.slice(0, idx));
  const id = cursor.slice(idx + 1);
  if (!Number.isFinite(ms)) return cursor;
  return `${ms - t0}_${uuidToB64(id)}`;
};

const pickBaseTs = (...candidates: Array<Date | string | number | null | undefined>): number => {
  for (const c of candidates) {
    const ms = toMs(c);
    if (ms !== null) return ms;
  }
  return 0;
};

export const encodeWireUsers = (users: Array<UserLike | Record<string, unknown>>): WireUsersPayload => {
  const typedUsers = users as UserLike[];
  const t0 = pickBaseTs(typedUsers[0]?.lastSeen);
  const r: WireListUserTuple[] = typedUsers.map((u) => {
    const idB64 = uuidToB64(u.id);
    const online: 0 | 1 = u.isOnline ? 1 : 0;
    const lastSeenDelta = encodeTs(u.lastSeen, t0);
    if (u.about) {
      return [idB64, u.firstName, u.lastName, online, lastSeenDelta, u.avatar ? u.avatar : 0, u.about];
    }
    if (u.avatar) {
      return [idB64, u.firstName, u.lastName, online, lastSeenDelta, u.avatar];
    }
    return [idB64, u.firstName, u.lastName, online, lastSeenDelta];
  });
  return { w: 2, k: "u", t: t0, r };
};

const encodeUsersTableAndChats = (
  chats: ChatInput[],
  usersMap: Record<string, unknown>,
  t0: number,
) => {
  const userIdxMap = new Map<string, number>();
  const u: WireSlimUserTuple[] = [];
  const usersById = new Map<string, UserLike>();

  for (const [id, rawUser] of Object.entries(usersMap)) {
    const userObj = rawUser as UserLike;
    userIdxMap.set(id, u.length);
    usersById.set(id, userObj);
    u.push(encodeSlimUserTuple(userObj, t0));
  }

  const c: WireChatTuple[] = chats.map((chat) => {
    const memberRefs = chat.memberIds.map((mid) => {
      const idx = userIdxMap.get(mid);
      return idx !== undefined ? idx : uuidToB64(mid);
    });
    const base: WireChatTuple = [
      uuidToB64(chat.id),
      chat.name,
      chat.isGroup ? 1 : 0,
      encodeTs(chat.lastMessageAt, t0),
      chat.unreadCount,
      memberRefs,
    ];
    if (chat.lastMessage) {
      return [...base, encodeMsgTuple(chat.lastMessage, t0, userIdxMap)] as WireChatTuple;
    }
    return base;
  });

  return { u, c, userIdxMap, usersById };
};

export const encodeWireChats = (data: {
  chats: ChatInput[];
  users: Record<string, unknown>;
}): WireChatsPayload => {
  const firstUser = Object.values(data.users)[0] as UserLike | undefined;
  const t0 = pickBaseTs(data.chats[0]?.lastMessageAt, firstUser?.lastSeen);
  const { u, c } = encodeUsersTableAndChats(data.chats, data.users, t0);
  return { w: 2, k: "c", t: t0, u, c };
};

export const encodeWireMessages = (data: MessagesInput): WireMessagesPayload => {
  const t0 = pickBaseTs(data.messages[0]?.createdAt);
  const userIdxMap = new Map<string, number>();
  const u: Array<WireSenderTuple | string> = [];
  const sendersObj = (data.senders ?? {}) as Record<string, SenderInput>;

  for (const [sid, sender] of Object.entries(sendersObj)) {
    userIdxMap.set(sid, u.length);
    u.push(encodeSenderTuple(sender));
  }

  for (const msg of data.messages) {
    if (!userIdxMap.has(msg.senderId)) {
      userIdxMap.set(msg.senderId, u.length);
      u.push(uuidToB64(msg.senderId));
    }
  }

  const m = data.messages.map((msg) => encodeMsgTuple(msg, t0, userIdxMap));
  const out: WireMessagesPayload = { w: 2, k: "m", t: t0, u, m };
  const n = encodeWireCursor(data.nextCursor, t0);
  if (n !== undefined) out.n = n;
  if (data.senders === undefined) out.o = 1;
  return out;
};

export const encodeWireBootstrap = (data: BootstrapInput): WireBootstrapPayload => {
  if (!data.authenticated) {
    return { w: 2, k: "b", a: 0, csrf: data.csrfToken };
  }

  const firstUser = Object.values(data.users)[0] as UserLike | undefined;
  const t0 = pickBaseTs(
    data.chats[0]?.lastMessageAt,
    data.activeMessages?.messages[0]?.createdAt,
    data.user.lastSeen,
    firstUser?.lastSeen,
  );

  const { u, c, userIdxMap, usersById } = encodeUsersTableAndChats(
    data.chats,
    data.users,
    t0,
  );

  let me: WireMeTuple;
  const meIdx = userIdxMap.get(data.user.id);
  const tableMe = usersById.get(data.user.id);
  if (
    meIdx !== undefined &&
    tableMe &&
    tableMe.firstName === data.user.firstName &&
    tableMe.lastName === data.user.lastName &&
    Boolean(tableMe.isOnline) === Boolean(data.user.isOnline) &&
    toMs(tableMe.lastSeen) === toMs(data.user.lastSeen) &&
    (tableMe.avatar ?? null) === (data.user.avatar ?? null)
  ) {
    me = [meIdx, data.user.email ?? "", data.user.about ?? null];
  } else {
    me = [
      uuidToB64(data.user.id),
      data.user.firstName,
      data.user.lastName,
      data.user.email ?? "",
      data.user.isOnline ? 1 : 0,
      encodeTs(data.user.lastSeen, t0),
      data.user.avatar ?? null,
      data.user.about ?? null,
    ];
  }

  const out: WireBootstrapPayload = {
    w: 2,
    k: "b",
    a: 1,
    csrf: data.csrfToken,
    t: t0,
    u,
    c,
    me,
  };

  if (data.activeChatId) {
    const activeIdx = data.chats.findIndex((chat) => chat.id === data.activeChatId);
    out.ac = activeIdx >= 0 ? activeIdx : uuidToB64(data.activeChatId);
  }

  if (data.activeMessages) {
    const msgs = data.activeMessages.messages.map((msg) =>
      encodeMsgTuple(msg, t0, userIdxMap),
    );
    const n = encodeWireCursor(data.activeMessages.nextCursor, t0);
    out.am = n !== undefined ? [msgs, n] : [msgs];

    const extraSenders: WireSenderTuple[] = [];
    const sendersObj = (data.activeMessages.senders ?? {}) as Record<string, SenderInput>;
    for (const [sid, sender] of Object.entries(sendersObj)) {
      const tableUser = usersById.get(sid);
      if (
        !tableUser ||
        tableUser.firstName !== sender.firstName ||
        tableUser.lastName !== sender.lastName ||
        (tableUser.avatar ?? undefined) !== (sender.avatar ?? undefined)
      ) {
        extraSenders.push(encodeSenderTuple(sender));
      }
    }
    if (extraSenders.length > 0) {
      out.xs = extraSenders;
    }
  }

  return out;
};

const hasWireToken = (
  headers: Record<string, string | string[] | undefined>,
  target: string,
): boolean => {
  const v = headers["x-wire"];
  if (!v) return false;
  const raw = Array.isArray(v) ? v.join(",") : v;
  if (raw === target) return true;
  for (const part of raw.split(",")) {
    if (part.trim() === target) return true;
  }
  return false;
};

export const wantsWireV3 = (headers: Record<string, string | string[] | undefined>): boolean =>
  hasWireToken(headers, "3");

export const wantsWireV2 = (headers: Record<string, string | string[] | undefined>): boolean =>
  !wantsWireV3(headers) && hasWireToken(headers, "2");
