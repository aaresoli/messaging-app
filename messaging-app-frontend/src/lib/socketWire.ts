import type { Message } from "../types";

export const WIRE_VERSION = 2;
export const WIRE_BINARY_VERSION = 3;

export const WIRE_EVENT = {
  CHAT_JOIN: "cj",
  CHAT_LEAVE: "cl",
  TYPING_START: "ts",
  TYPING_STOP: "tp",
  MESSAGE_SEND: "ms",
  MESSAGE_NEW: "mn",
  CHAT_UPDATED: "cu",
  MESSAGE_READ: "mr",
  PRESENCE_UPDATE: "pu",
  SYNC_NEEDED: "sn",
} as const;

const B64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64_REV = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_REV[B64_ALPHABET.charCodeAt(i)] = i;
}

const HEX = "0123456789abcdef";
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const B64_UUID_RE = /^[A-Za-z0-9_-]{21}[AQgw]$/;
const DELTA_THRESHOLD_MS = 1_000_000_000_000;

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
      B64_ALPHABET[(n >>> 18) & 63] +
      B64_ALPHABET[(n >>> 12) & 63] +
      B64_ALPHABET[(n >>> 6) & 63] +
      B64_ALPHABET[n & 63];
  }
  const last = bytes[15];
  out += B64_ALPHABET[(last >>> 2) & 63] + B64_ALPHABET[(last & 0x03) << 4];
  return out;
};

export const b64ToUuid = (val: string): string => {
  if (!B64_UUID_RE.test(val)) return val;
  const bytes = new Uint8Array(16);
  let b = 0;
  for (let i = 0; i < 20; i += 4) {
    const n =
      (B64_REV[val.charCodeAt(i)] << 18) |
      (B64_REV[val.charCodeAt(i + 1)] << 12) |
      (B64_REV[val.charCodeAt(i + 2)] << 6) |
      B64_REV[val.charCodeAt(i + 3)];
    bytes[b++] = (n >>> 16) & 0xff;
    bytes[b++] = (n >>> 8) & 0xff;
    bytes[b++] = n & 0xff;
  }
  const c20 = B64_REV[val.charCodeAt(20)];
  const c21 = B64_REV[val.charCodeAt(21)];
  bytes[15] = ((c20 << 2) | (c21 >>> 4)) & 0xff;

  let hex = "";
  for (let i = 0; i < 16; i++) {
    const byte = bytes[i];
    hex += HEX[byte >>> 4] + HEX[byte & 0x0f];
    if (i === 3 || i === 5 || i === 7 || i === 9) hex += "-";
  }
  return hex;
};

const MSG_TYPES: readonly Message["type"][] = [
  "TEXT",
  "IMAGE",
  "VIDEO",
  "AUDIO",
  "FILE",
];
const MSG_STATUSES: readonly Message["status"][] = [
  "SENT",
  "DELIVERED",
  "READ",
  "SENDING",
  "FAILED",
];

export const decodeMsgFlags = (
  flags: number,
): { type: Message["type"]; status: Message["status"] } => ({
  type: MSG_TYPES[flags & 0x07] ?? "TEXT",
  status: MSG_STATUSES[(flags >>> 3) & 0x07] ?? "SENT",
});

export type WireUserPair = [alias: number, userB64: string];
export type WireUserRef = number | WireUserPair | string;

export type WireMediaTuple =
  | [url: string]
  | [url: string, mimeType: string | null]
  | [url: string, mimeType: string | null, size: number | null];

export type WireMessageNewTuple =
  | [
      idB64: string,
      chatRef: string | number,
      senderRef: WireUserRef,
      content: string,
      tsVal: number,
    ]
  | [
      idB64: string,
      chatRef: string | number,
      senderRef: WireUserRef,
      content: string,
      tsVal: number,
      flags: number,
    ]
  | [
      idB64: string,
      chatRef: string | number,
      senderRef: WireUserRef,
      content: string,
      tsVal: number,
      flags: number,
      clientMsgB64: string | null,
    ]
  | [
      idB64: string,
      chatRef: string | number,
      senderRef: WireUserRef,
      content: string,
      tsVal: number,
      flags: number,
      clientMsgB64: string | null,
      media: WireMediaTuple,
    ];

export type WireChatUpdatedTuple =
  | [
      chatRef: string | number,
      idB64: string,
      senderRef: WireUserRef,
      content: string,
      tsVal: number,
    ]
  | [
      chatRef: string | number,
      idB64: string,
      senderRef: WireUserRef,
      content: string,
      tsVal: number,
      flags: number,
    ]
  | [
      chatRef: string | number,
      idB64: string,
      senderRef: WireUserRef,
      content: string,
      tsVal: number,
      flags: number,
      media: WireMediaTuple,
    ];

export type WirePresenceTuple =
  | [userRef: WireUserRef, online: 1]
  | [userRef: WireUserRef, online: 0, lastSeenVal: number];

export type WireTypingTuple = [chatRef: string | number, userRef: WireUserRef];

export type WireReadTuple = [
  chatRef: string | number,
  userRef: WireUserRef,
  readAtVal: number,
];

export type WireSendAck =
  | [ok: 1, idB64: string, tsVal: number]
  | [ok: 1, idB64: string, tsVal: number, statusIdx: number]
  | [ok: 0, message?: string];

export type WireJoinAck =
  | [ok: 1, chatAlias: number]
  | [ok: 1, chatAlias: number, t0OrMembers: number | WireUserPair[]]
  | [ok: 1, chatAlias: number, t0Ms: number, members: WireUserPair[]]
  | [ok: 0, message?: string];

export const encodeChatRef = (
  chatId: string,
  chatToAlias: ReadonlyMap<string, number>,
): string | number => {
  const alias = chatToAlias.get(chatId);
  return alias !== undefined ? alias : uuidToB64(chatId);
};

export const decodeChatRef = (
  chatRef: string | number,
  aliasToChat: ReadonlyMap<number, string>,
): string | null => {
  if (typeof chatRef === "number") {
    return aliasToChat.get(chatRef) ?? null;
  }
  return typeof chatRef === "string" ? b64ToUuid(chatRef) : null;
};

export const decodeJoinAck = (ack: unknown): number | null => {
  if (
    Array.isArray(ack) &&
    ack[0] === 1 &&
    typeof ack[1] === "number" &&
    Number.isInteger(ack[1])
  ) {
    return ack[1];
  }
  return null;
};

export const encodeWireSendMessage = (
  chatId: string,
  content: string,
  clientMessageId: string | undefined,
  chatToAlias: ReadonlyMap<string, number>,
): [string | number, string] | [string | number, string, string] => {
  const chatRef = encodeChatRef(chatId, chatToAlias);
  if (clientMessageId) {
    return [chatRef, content, uuidToB64(clientMessageId)];
  }
  return [chatRef, content];
};

const decodeMedia = (tuple: WireMediaTuple | undefined): Message["media"] => {
  if (!tuple || !tuple[0]) return undefined;
  return {
    url: tuple[0],
    mimeType: tuple[1] ?? null,
    size: tuple[2] ?? null,
  };
};

export const decodeSendAck = (
  ack: unknown,
  t0Ms: number | null = null,
):
  | { ok: true; id: string; createdAt: string; status: Message["status"] }
  | { ok: false; message: string } => {
  if (Array.isArray(ack)) {
    if (ack[0] === 1 && typeof ack[1] === "string" && typeof ack[2] === "number") {
      const tsMs =
        t0Ms !== null && Math.abs(ack[2]) < DELTA_THRESHOLD_MS
          ? t0Ms + ack[2]
          : ack[2];
      const statusIdx = typeof ack[3] === "number" ? ack[3] : 0;
      return {
        ok: true,
        id: b64ToUuid(ack[1]),
        createdAt: new Date(tsMs).toISOString(),
        status: MSG_STATUSES[statusIdx] ?? "SENT",
      };
    }
    return {
      ok: false,
      message: typeof ack[1] === "string" ? ack[1] : "Message failed",
    };
  }
  const legacy = ack as
    | {
        ok?: boolean;
        id?: string;
        createdAt?: string;
        status?: Message["status"];
        message?: string;
      }
    | undefined;
  if (legacy?.ok && legacy.id && legacy.createdAt && legacy.status) {
    return {
      ok: true,
      id: legacy.id,
      createdAt: legacy.createdAt,
      status: legacy.status,
    };
  }
  return { ok: false, message: legacy?.message ?? "Message failed" };
};

export const decodeUserRef = (
  ref: WireUserRef,
  aliasToUser?: Map<number, string>,
): string | null => {
  if (typeof ref === "number") {
    return aliasToUser?.get(ref) ?? null;
  }
  if (Array.isArray(ref)) {
    const uid = b64ToUuid(ref[1]);
    aliasToUser?.set(ref[0], uid);
    return uid;
  }
  return typeof ref === "string" ? b64ToUuid(ref) : null;
};

export const decodeTs = (val: number, t0Ms: number | null): string => {
  const ms =
    t0Ms !== null && Math.abs(val) < DELTA_THRESHOLD_MS ? t0Ms + val : val;
  return new Date(ms).toISOString();
};

export const decodeWireMessageNew = (
  tuple: WireMessageNewTuple,
  aliasToChat: ReadonlyMap<number, string>,
  aliasToUser?: Map<number, string>,
  t0Ms: number | null = null,
): Message => {
  const { type, status } = decodeMsgFlags(tuple[5] ?? 0);
  const chatId = decodeChatRef(tuple[1], aliasToChat) ?? undefined;
  const senderId = decodeUserRef(tuple[2], aliasToUser) ?? "";
  const msg: Message = {
    id: b64ToUuid(tuple[0]),
    chatId,
    senderId,
    content: tuple[3],
    type,
    status,
    createdAt: decodeTs(tuple[4], t0Ms),
  };
  if (tuple[6]) {
    msg.clientMessageId = b64ToUuid(tuple[6]);
  }
  const media = decodeMedia(tuple[7]);
  if (media) msg.media = media;
  return msg;
};

export const decodeWireChatUpdated = (
  tuple: WireChatUpdatedTuple,
  aliasToChat: ReadonlyMap<number, string>,
  aliasToUser?: Map<number, string>,
  t0Ms: number | null = null,
): Message => {
  const { type, status } = decodeMsgFlags(tuple[5] ?? 0);
  const chatId = decodeChatRef(tuple[0], aliasToChat) ?? undefined;
  const senderId = decodeUserRef(tuple[2], aliasToUser) ?? "";
  const msg: Message = {
    id: b64ToUuid(tuple[1]),
    chatId,
    senderId,
    content: tuple[3],
    type,
    status,
    createdAt: decodeTs(tuple[4], t0Ms),
  };
  const media = decodeMedia(tuple[6]);
  if (media) msg.media = media;
  return msg;
};

export const decodeWirePresence = (
  tuple: WirePresenceTuple,
  aliasToUser?: Map<number, string>,
  t0Ms: number | null = null,
): { userId: string; isOnline: boolean; lastSeen?: string } => {
  const userId = decodeUserRef(tuple[0], aliasToUser) ?? "";
  if (tuple[1] === 1) {
    return { userId, isOnline: true };
  }
  return {
    userId,
    isOnline: false,
    lastSeen: decodeTs(tuple[2], t0Ms),
  };
};

function makeSessionPrefix(): string {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    let out = "";
    for (let i = 0; i < bytes.length; i++) {
      out += B64_ALPHABET[bytes[i] & 63];
    }
    return out;
  }
  return Math.random().toString(36).slice(2, 6).padEnd(4, "0");
}

export const createWireClientSession = () => {
  const chatToAlias = new Map<string, number>();
  const aliasToChat = new Map<number, string>();
  const aliasToUser = new Map<number, string>();
  const shortClientIds = new Map<string, string>();
  let sessionPrefix = makeSessionPrefix();
  let clientMsgSeq = 0;
  let t0Ms: number | null = null;

  const reset = () => {
    chatToAlias.clear();
    aliasToChat.clear();
    aliasToUser.clear();
    shortClientIds.clear();
    sessionPrefix = makeSessionPrefix();
    clientMsgSeq = 0;
    t0Ms = null;
  };

  const shortenClientMessageId = (clientMessageId: string): string => {
    const existing = shortClientIds.get(clientMessageId);
    if (existing) return existing;
    const shortId = `${sessionPrefix}${clientMsgSeq.toString(36)}`;
    clientMsgSeq += 1;
    shortClientIds.set(clientMessageId, shortId);
    return shortId;
  };

  const applyJoinAck = (chatId: string, ack: unknown) => {
    if (!Array.isArray(ack) || ack[0] !== 1 || typeof ack[1] !== "number") {
      return null;
    }
    const chatAlias = ack[1];
    chatToAlias.set(chatId, chatAlias);
    aliasToChat.set(chatAlias, chatId);

    const third = ack[2];
    let members: unknown = undefined;
    if (typeof third === "number") {
      t0Ms = third;
      members = ack[3];
    } else if (Array.isArray(third)) {
      members = third;
    }
    if (Array.isArray(members)) {
      for (const pair of members) {
        if (
          Array.isArray(pair) &&
          typeof pair[0] === "number" &&
          typeof pair[1] === "string"
        ) {
          aliasToUser.set(pair[0], b64ToUuid(pair[1]));
        }
      }
    }
    return chatAlias;
  };

  return {
    reset,
    getT0Ms: () => t0Ms,
    shortenClientMessageId,
    encodeChatRef: (chatId: string) => encodeChatRef(chatId, chatToAlias),
    encodeSendMessage: (
      chatId: string,
      content: string,
      clientMessageId?: string,
    ) => {
      const chatRef = encodeChatRef(chatId, chatToAlias);
      return clientMessageId
        ? ([chatRef, content, shortenClientMessageId(clientMessageId)] as const)
        : ([chatRef, content] as const);
    },
    applyJoinAck,
    decodeSendAck: (ack: unknown) => decodeSendAck(ack, t0Ms),
    decodeMessageNew: (tuple: WireMessageNewTuple) =>
      decodeWireMessageNew(tuple, aliasToChat, aliasToUser, t0Ms),
    decodeChatUpdated: (tuple: WireChatUpdatedTuple) =>
      decodeWireChatUpdated(tuple, aliasToChat, aliasToUser, t0Ms),
    decodePresence: (tuple: WirePresenceTuple) =>
      decodeWirePresence(tuple, aliasToUser, t0Ms),
    decodeTyping: (tuple: WireTypingTuple) => ({
      chatId: decodeChatRef(tuple[0], aliasToChat),
      userId: decodeUserRef(tuple[1], aliasToUser),
    }),
    decodeRead: (tuple: WireReadTuple) => ({
      chatId: decodeChatRef(tuple[0], aliasToChat),
      userId: decodeUserRef(tuple[1], aliasToUser),
      readAt: decodeTs(tuple[2], t0Ms),
    }),
  };
};
