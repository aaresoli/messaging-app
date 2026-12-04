import type {
  BootstrapResponse,
  Chat,
  ChatsResponse,
  Message,
  MessagesPage,
  SenderSummary,
  User,
  UsersMap,
} from "../types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const B64_UUID_RE = /^[A-Za-z0-9_-]{22}$/;
const B64_ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHA.length; i++) {
  B64_LOOKUP[B64_ALPHA.charCodeAt(i)] = i;
}

const MSG_TYPES: Message["type"][] = ["TEXT", "IMAGE", "VIDEO", "AUDIO", "FILE"];
const MSG_STATUSES: Message["status"][] = ["SENT", "DELIVERED", "READ", "SENDING", "FAILED"];

export const uuidToB64 = (id: string): string => {
  if (!UUID_RE.test(id)) return id;
  const hex = id.replace(/-/g, "");
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  let out = "";
  for (let i = 0; i < 15; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      B64_ALPHA[(n >> 18) & 63] +
      B64_ALPHA[(n >> 12) & 63] +
      B64_ALPHA[(n >> 6) & 63] +
      B64_ALPHA[n & 63];
  }
  const last = bytes[15];
  out += B64_ALPHA[last >> 2] + B64_ALPHA[(last & 3) << 4];
  return out;
};

export const b64ToUuid = (s: string): string => {
  if (!B64_UUID_RE.test(s)) return s;
  let buf = 0;
  let bits = 0;
  let hex = "";
  for (let i = 0; i < 22; i++) {
    const code = s.charCodeAt(i);
    const val = code < 128 ? B64_LOOKUP[code] : -1;
    if (val < 0) return s;
    buf = (buf << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      const byte = (buf >> bits) & 0xff;
      hex += byte.toString(16).padStart(2, "0");
      if (hex.length === 8 || hex.length === 13 || hex.length === 18 || hex.length === 23) {
        hex += "-";
      }
    }
  }
  return hex;
};

type WireMediaTuple =
  | [string]
  | [string, string | null | 0]
  | [string, string | null | 0, number | null];

type WireMsgTuple =
  | [string, number | string, string, number | null, number]
  | [string, number | string, string, number | null, number, string]
  | [string, number | string, string, number | null, number, string | 0, WireMediaTuple];

type WireSlimUserTuple =
  | [string, string, string, 0 | 1, number | null]
  | [string, string, string, 0 | 1, number | null, string];

type WireListUserTuple =
  | [string, string, string, 0 | 1, number | null]
  | [string, string, string, 0 | 1, number | null, string]
  | [string, string, string, 0 | 1, number | null, string | 0, string];

type WireSenderTuple =
  | [string, string, string]
  | [string, string, string, string];

type WireChatTuple =
  | [string, string, 0 | 1, number | null, number, Array<number | string>]
  | [string, string, 0 | 1, number | null, number, Array<number | string>, WireMsgTuple];

type WireMeTuple =
  | [number, string, string | null]
  | [string, string, string, string, 0 | 1, number | null, string | null, string | null];

export type WirePayload =
  | { w: 2; k: "u"; t: number; r: WireListUserTuple[] }
  | { w: 2; k: "c"; t: number; u: WireSlimUserTuple[]; c: WireChatTuple[] }
  | {
      w: 2;
      k: "m";
      t: number;
      u: Array<WireSenderTuple | string>;
      m: WireMsgTuple[];
      n?: string;
      o?: 1;
    }
  | { w: 2; k: "b"; a: 0; csrf: string }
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

export const isWirePayload = (value: unknown): value is WirePayload =>
  value !== null &&
  typeof value === "object" &&
  (value as { w?: unknown }).w === 2 &&
  typeof (value as { k?: unknown }).k === "string";

const decodeTs = (delta: number | null, t0: number): string | undefined => {
  if (delta === null) return undefined;
  return new Date(t0 + delta).toISOString();
};

const decodeMedia = (tuple: WireMediaTuple): NonNullable<Message["media"]> => {
  const out: NonNullable<Message["media"]> = { url: tuple[0] };
  if (tuple.length >= 2 && tuple[1] !== 0) {
    out.mimeType = tuple[1];
  }
  if (tuple.length >= 3) {
    out.size = tuple[2];
  }
  return out;
};

const decodeMsgTuple = (tuple: WireMsgTuple, t0: number, userIds: string[]): Message => {
  const flags = tuple[4];
  const type = MSG_TYPES[(flags >> 3) & 0x7] ?? "TEXT";
  const status = MSG_STATUSES[flags & 0x7] ?? "SENT";
  const senderRef = tuple[1];
  const senderId =
    typeof senderRef === "number" ? (userIds[senderRef] ?? "") : b64ToUuid(senderRef);

  const msg: Message = {
    id: b64ToUuid(tuple[0]),
    senderId,
    content: tuple[2],
    type,
    status,
    createdAt: decodeTs(tuple[3], t0) ?? "",
  };

  if (tuple.length >= 6 && tuple[5] !== 0 && typeof tuple[5] === "string") {
    msg.clientMessageId = tuple[5];
  }
  if (tuple.length >= 7 && tuple[6]) {
    msg.media = decodeMedia(tuple[6]);
  }
  return msg;
};

const decodeCursor = (cursor: string | undefined, t0: number): string | null => {
  if (!cursor) return null;
  const idx = cursor.indexOf("_");
  if (idx === -1) return b64ToUuid(cursor);
  const delta = Number(cursor.slice(0, idx));
  const id = cursor.slice(idx + 1);
  if (!Number.isFinite(delta)) return cursor;
  return `${t0 + delta}_${b64ToUuid(id)}`;
};

const decodeSlimUsersAndChats = (
  uTuples: WireSlimUserTuple[],
  cTuples: WireChatTuple[],
  t0: number,
): { users: UsersMap; chats: Chat[]; userIds: string[] } => {
  const users: UsersMap = {};
  const userIds: string[] = [];

  for (const t of uTuples) {
    const id = b64ToUuid(t[0]);
    userIds.push(id);
    const user: User = {
      id,
      firstName: t[1],
      lastName: t[2],
      isOnline: t[3] === 1,
    };
    const lastSeen = decodeTs(t[4], t0);
    if (lastSeen !== undefined) user.lastSeen = lastSeen;
    if (t[5]) user.avatar = t[5];
    users[id] = user;
  }

  const chats: Chat[] = cTuples.map((ct) => {
    const memberIds = ct[5].map((ref) =>
      typeof ref === "number" ? (userIds[ref] ?? "") : b64ToUuid(ref),
    );
    return {
      id: b64ToUuid(ct[0]),
      name: ct[1],
      isGroup: ct[2] === 1,
      lastMessageAt: decodeTs(ct[3], t0) ?? "",
      unreadCount: ct[4],
      memberIds,
      lastMessage: ct[6] ? decodeMsgTuple(ct[6], t0, userIds) : null,
    };
  });

  return { users, chats, userIds };
};

export const decodeWirePayload = <T>(raw: unknown): T => {
  if (!isWirePayload(raw)) return raw as T;

  if (raw.k === "u") {
    const users: User[] = raw.r.map((t) => {
      const user: User = {
        id: b64ToUuid(t[0]),
        firstName: t[1],
        lastName: t[2],
        isOnline: t[3] === 1,
      };
      const lastSeen = decodeTs(t[4], raw.t);
      if (lastSeen !== undefined) user.lastSeen = lastSeen;
      if (t[5] && typeof t[5] === "string") user.avatar = t[5];
      if (t.length >= 7 && t[6]) user.about = t[6];
      return user;
    });
    return { users } as T;
  }

  if (raw.k === "c") {
    const { users, chats } = decodeSlimUsersAndChats(raw.u, raw.c, raw.t);
    return { chats, users } satisfies ChatsResponse as T;
  }

  if (raw.k === "m") {
    const userIds: string[] = [];
    let senders: Record<string, SenderSummary> | undefined =
      raw.o === 1 ? undefined : {};

    for (const entry of raw.u) {
      if (typeof entry === "string") {
        userIds.push(b64ToUuid(entry));
      } else {
        const id = b64ToUuid(entry[0]);
        userIds.push(id);
        if (!senders) senders = {};
        const summary: SenderSummary = {
          id,
          firstName: entry[1],
          lastName: entry[2],
        };
        if (entry[3]) summary.avatar = entry[3];
        senders[id] = summary;
      }
    }

    const messages = raw.m.map((mt) => decodeMsgTuple(mt, raw.t, userIds));
    const nextCursor = decodeCursor(raw.n, raw.t);
    const out: MessagesPage = {
      messages,
      ...(senders !== undefined ? { senders } : {}),
      nextCursor,
    };
    return out as T;
  }

  if (raw.k === "b") {
    if (raw.a === 0) {
      return {
        authenticated: false,
        csrfToken: raw.csrf,
      } satisfies BootstrapResponse as T;
    }

    const { users, chats, userIds } = decodeSlimUsersAndChats(raw.u, raw.c, raw.t);

    let user: User;
    if (raw.me.length === 3) {
      const base = users[userIds[raw.me[0]]];
      user = {
        id: base.id,
        firstName: base.firstName,
        lastName: base.lastName,
        email: raw.me[1],
        avatar: base.avatar ?? null,
        about: raw.me[2],
        isOnline: Boolean(base.isOnline),
      };
      if (base.lastSeen !== undefined) user.lastSeen = base.lastSeen;
    } else {
      const m = raw.me;
      user = {
        id: b64ToUuid(m[0]),
        firstName: m[1],
        lastName: m[2],
        email: m[3],
        isOnline: m[4] === 1,
        avatar: m[6],
        about: m[7],
      };
      const lastSeen = decodeTs(m[5], raw.t);
      if (lastSeen !== undefined) user.lastSeen = lastSeen;
    }

    const activeChatId =
      raw.ac === undefined
        ? null
        : typeof raw.ac === "number"
          ? (chats[raw.ac]?.id ?? null)
          : b64ToUuid(raw.ac);

    let activeMessages: MessagesPage | null = null;
    if (raw.am) {
      const messages = raw.am[0].map((mt) => decodeMsgTuple(mt, raw.t, userIds));
      const nextCursor = decodeCursor(raw.am[1], raw.t);
      const extraMap = new Map<string, SenderSummary>();
      if (raw.xs) {
        for (const s of raw.xs) {
          const id = b64ToUuid(s[0]);
          const summary: SenderSummary = {
            id,
            firstName: s[1],
            lastName: s[2],
          };
          if (s[3]) summary.avatar = s[3];
          extraMap.set(id, summary);
        }
      }
      const senders: Record<string, SenderSummary> = {};
      for (const msg of messages) {
        if (senders[msg.senderId]) continue;
        const extra = extraMap.get(msg.senderId);
        if (extra) {
          senders[msg.senderId] = extra;
          continue;
        }
        const u = users[msg.senderId];
        if (u) {
          const summary: SenderSummary = {
            id: u.id,
            firstName: u.firstName,
            lastName: u.lastName,
          };
          if (u.avatar) summary.avatar = u.avatar;
          senders[msg.senderId] = summary;
        }
      }
      activeMessages = { messages, senders, nextCursor };
    }

    return {
      authenticated: true,
      csrfToken: raw.csrf,
      user,
      chats,
      users,
      activeChatId,
      activeMessages,
    } satisfies BootstrapResponse as T;
  }

  return raw as T;
};
