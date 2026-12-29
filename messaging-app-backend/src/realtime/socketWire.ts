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
  CHAT_EVENT: "ev",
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

const MSG_TYPES = ["TEXT", "IMAGE", "VIDEO", "AUDIO", "FILE"] as const;
const MSG_STATUSES = ["SENT", "DELIVERED", "READ", "SENDING", "FAILED"] as const;

export type WireMessageType = (typeof MSG_TYPES)[number];
export type WireMessageStatus = (typeof MSG_STATUSES)[number];

export const encodeMsgFlags = (type?: string, status?: string): number => {
  const tIdx = Math.max(0, MSG_TYPES.indexOf((type ?? "TEXT") as WireMessageType));
  const sIdx = Math.max(0, MSG_STATUSES.indexOf((status ?? "SENT") as WireMessageStatus));
  return (sIdx << 3) | tIdx;
};

export const decodeMsgFlags = (
  flags: number,
): { type: WireMessageType; status: WireMessageStatus } => ({
  type: MSG_TYPES[flags & 0x07] ?? "TEXT",
  status: MSG_STATUSES[(flags >>> 3) & 0x07] ?? "SENT",
});

export const toEpochMs = (ts: Date | string | number | undefined): number => {
  if (typeof ts === "number") return ts;
  if (ts instanceof Date) return ts.getTime();
  if (typeof ts === "string") {
    const parsed = Date.parse(ts);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return Date.now();
};

export type WireUserPair = [alias: number, userB64: string];
export type WireUserRef = number | WireUserPair | string;

export type WireMediaTuple =
  | [url: string]
  | [url: string, mimeType: string | null]
  | [url: string, mimeType: string | null, size: number | null];

export type WireMessageLike = {
  id: string;
  chatId?: string;
  senderId: string;
  content?: string;
  type?: string;
  status: string;
  clientMessageId?: string | null;
  createdAt?: Date | string;
  media?: {
    url: string;
    mimeType?: string | null;
    size?: number | null;
  } | null;
};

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

const encodeMedia = (
  media: WireMessageLike["media"],
): WireMediaTuple | undefined => {
  if (!media?.url) return undefined;
  if (media.size !== undefined && media.size !== null) {
    return [media.url, media.mimeType ?? null, media.size];
  }
  if (media.mimeType !== undefined && media.mimeType !== null) {
    return [media.url, media.mimeType];
  }
  return [media.url];
};

export const encodeWireMessageNew = (
  message: WireMessageLike,
  chatRef: string | number,
  senderRef: WireUserRef = uuidToB64(message.senderId),
  tsVal: number = toEpochMs(message.createdAt),
  includeClientMessageId = false,
): WireMessageNewTuple => {
  const idB64 = uuidToB64(message.id);
  const content = message.content ?? "";
  const flags = encodeMsgFlags(message.type, message.status);
  const clientMsgB64 =
    includeClientMessageId && message.clientMessageId
      ? uuidToB64(message.clientMessageId)
      : null;
  const media = encodeMedia(message.media);

  if (media) {
    return [idB64, chatRef, senderRef, content, tsVal, flags, clientMsgB64, media];
  }
  if (clientMsgB64 !== null) {
    return [idB64, chatRef, senderRef, content, tsVal, flags, clientMsgB64];
  }
  if (flags !== 0) {
    return [idB64, chatRef, senderRef, content, tsVal, flags];
  }
  return [idB64, chatRef, senderRef, content, tsVal];
};

export const encodeWireChatUpdated = (
  message: WireMessageLike,
  chatRef: string | number,
  senderRef: WireUserRef = uuidToB64(message.senderId),
  tsVal: number = toEpochMs(message.createdAt),
): WireChatUpdatedTuple => {
  const idB64 = uuidToB64(message.id);
  const content = message.content ?? "";
  const flags = encodeMsgFlags(message.type, message.status);
  const media = encodeMedia(message.media);

  if (media) {
    return [chatRef, idB64, senderRef, content, tsVal, flags, media];
  }
  if (flags !== 0) {
    return [chatRef, idB64, senderRef, content, tsVal, flags];
  }
  return [chatRef, idB64, senderRef, content, tsVal];
};

export const encodeSendAck = (
  id: string,
  createdAt: Date | string | number,
  status: string,
  t0Ms?: number,
): WireSendAck => {
  const idB64 = uuidToB64(id);
  const tsMs = toEpochMs(createdAt);
  const tsVal = t0Ms !== undefined ? tsMs - t0Ms : tsMs;
  const sIdx = MSG_STATUSES.indexOf(status as WireMessageStatus);
  if (sIdx > 0) {
    return [1, idB64, tsVal, sIdx];
  }
  return [1, idB64, tsVal];
};

export const encodeWirePresence = (
  userRef: WireUserRef,
  isOnline: boolean,
  lastSeen: Date | number,
  t0Ms?: number,
): WirePresenceTuple => {
  if (isOnline) return [userRef, 1];
  const ms = typeof lastSeen === "number" ? lastSeen : lastSeen.getTime();
  const tsVal = t0Ms !== undefined ? ms - t0Ms : ms;
  return [userRef, 0, tsVal];
};
