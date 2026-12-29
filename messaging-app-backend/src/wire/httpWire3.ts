import type { Ext, FormattedMessage, UserLike } from "../services/formatters.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MSG_TYPES = ["TEXT", "IMAGE", "VIDEO", "AUDIO", "FILE"] as const;
const MSG_STATUSES = ["SENT", "DELIVERED", "READ", "SENDING", "FAILED"] as const;

export const W3_KIND = {
  USERS: 0x30,
  CHATS: 0x31,
  MESSAGES: 0x32,
  BOOTSTRAP_UNAUTH: 0x33,
  BOOTSTRAP_AUTH: 0x34,
  MSG_ACK_TEXT: 0x35,
  MSG_ACK_FULL: 0x36,
} as const;

const textEncoder = new TextEncoder();

class BinWriter {
  private buf: Uint8Array;
  private pos = 0;

  constructor(initialCapacity = 256) {
    this.buf = new Uint8Array(initialCapacity);
  }

  private ensure(extra: number) {
    const needed = this.pos + extra;
    if (needed <= this.buf.length) return;
    let nextLen = this.buf.length * 2;
    while (nextLen < needed) nextLen *= 2;
    const next = new Uint8Array(nextLen);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
  }

  u8(v: number) {
    this.ensure(1);
    this.buf[this.pos++] = v & 0xff;
  }

  bytes(src: Uint8Array) {
    this.ensure(src.length);
    this.buf.set(src, this.pos);
    this.pos += src.length;
  }

  uvarint(v: number) {
    let n = v < 0 ? 0 : Math.floor(v);
    this.ensure(9);
    while (n >= 128) {
      this.buf[this.pos++] = (n % 128) | 0x80;
      n = Math.floor(n / 128);
    }
    this.buf[this.pos++] = n;
  }

  svarint(v: number) {
    const n = Math.trunc(v);
    const zz = n >= 0 ? n * 2 : -n * 2 - 1;
    this.uvarint(zz);
  }

  str(s: string) {
    const encoded = textEncoder.encode(s);
    this.uvarint(encoded.length);
    this.bytes(encoded);
  }

  uuid16(id: string) {
    const hex = id.replace(/-/g, "");
    this.ensure(16);
    for (let i = 0; i < 16; i++) {
      this.buf[this.pos++] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
  }

  id(s: string) {
    if (UUID_RE.test(s)) {
      this.u8(0);
      this.uuid16(s);
      return;
    }
    const encoded = textEncoder.encode(s);
    this.uvarint(encoded.length + 1);
    this.bytes(encoded);
  }

  toBuffer(): Buffer {
    return Buffer.from(this.buf.buffer, this.buf.byteOffset, this.pos);
  }
}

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

const pickBaseTs = (...candidates: Array<Date | string | number | null | undefined>): number => {
  for (const c of candidates) {
    const ms = toMs(c);
    if (ms !== null) return ms;
  }
  return 0;
};

const msgTypeIdx = (type: string): number => {
  const idx = MSG_TYPES.indexOf(type as (typeof MSG_TYPES)[number]);
  return idx >= 0 ? idx : 0;
};

const msgStatusIdx = (status: string): number => {
  const idx = MSG_STATUSES.indexOf(status as (typeof MSG_STATUSES)[number]);
  return idx >= 0 ? idx : 0;
};

type ChatInput = {
  id: string;
  name: string;
  isGroup: boolean;
  lastMessageAt: Date | string;
  unreadCount: number;
  memberIds: string[];
  lastMessage: FormattedMessage | null;
  ext?: Ext;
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

const writeSlimUser = (w: BinWriter, u: UserLike, t0: number) => {
  w.id(u.id);
  w.str(u.firstName);
  w.str(u.lastName);
  const lastSeenMs = toMs(u.lastSeen);
  const hasLastSeen = lastSeenMs !== null;
  const hasAvatar = Boolean(u.avatar);
  const flags =
    (u.isOnline ? 1 : 0) |
    (hasLastSeen ? 2 : 0) |
    (hasAvatar ? 4 : 0);
  w.u8(flags);
  if (hasLastSeen) w.svarint(lastSeenMs - t0);
  if (hasAvatar && u.avatar) w.str(u.avatar);
};

const writeMedia = (w: BinWriter, media: NonNullable<FormattedMessage["media"]>) => {
  w.str(media.url);
  const hasMimeKey = media.mimeType !== undefined;
  const hasMimeVal = media.mimeType !== undefined && media.mimeType !== null;
  const hasSizeKey = media.size !== undefined;
  const hasSizeVal = media.size !== undefined && media.size !== null;
  const mFlags =
    (hasMimeKey ? 1 : 0) |
    (hasMimeVal ? 2 : 0) |
    (hasSizeKey ? 4 : 0) |
    (hasSizeVal ? 8 : 0);
  w.u8(mFlags);
  if (hasMimeVal && media.mimeType != null) w.str(media.mimeType);
  if (hasSizeVal && media.size != null) w.uvarint(media.size);
};

const writeMsg = (
  w: BinWriter,
  msg: FormattedMessage,
  t0: number,
  userIdxMap: Map<string, number>,
) => {
  w.id(msg.id);
  const idx = userIdxMap.get(msg.senderId);
  if (idx !== undefined) {
    w.uvarint(idx + 1);
  } else {
    w.u8(0);
    w.id(msg.senderId);
  }
  w.str(msg.content);
  const tsMs = toMs(msg.createdAt) ?? t0;
  w.svarint(tsMs - t0);
  const hasClientId = Boolean(msg.clientMessageId);
  const hasMedia = Boolean(msg.media);
  const flags =
    (msgStatusIdx(msg.status) & 0x7) |
    ((msgTypeIdx(msg.type) & 0x7) << 3) |
    (hasClientId ? 64 : 0) |
    (hasMedia ? 128 : 0);
  w.u8(flags);
  if (hasClientId && msg.clientMessageId) w.str(msg.clientMessageId);
  if (hasMedia && msg.media) writeMedia(w, msg.media);
};

const writeChat = (
  w: BinWriter,
  chat: ChatInput,
  t0: number,
  userIdxMap: Map<string, number>,
) => {
  w.id(chat.id);
  w.str(chat.name);
  const flags = (chat.isGroup ? 1 : 0) | (chat.lastMessage ? 2 : 0);
  w.u8(flags);
  const lastMsgAtMs = toMs(chat.lastMessageAt) ?? t0;
  w.svarint(lastMsgAtMs - t0);
  w.uvarint(chat.unreadCount);
  w.uvarint(chat.memberIds.length);
  for (const mid of chat.memberIds) {
    const idx = userIdxMap.get(mid);
    if (idx !== undefined) {
      w.uvarint(idx + 1);
    } else {
      w.u8(0);
      w.id(mid);
    }
  }
  if (chat.lastMessage) {
    writeMsg(w, chat.lastMessage, t0, userIdxMap);
  }
};

const writeCursor = (w: BinWriter, cursor: string, t0: number) => {
  const idx = cursor.indexOf("_");
  if (idx !== -1) {
    const ms = Number(cursor.slice(0, idx));
    const id = cursor.slice(idx + 1);
    if (Number.isFinite(ms)) {
      w.u8(1);
      w.svarint(ms - t0);
      w.id(id);
      return;
    }
  }
  w.u8(2);
  w.id(cursor);
};

// Older clients stop reading before this, so new fields do not break them.
const writeExt = (
  w: BinWriter,
  messages: Array<FormattedMessage | null>,
  chats: ChatInput[] = [],
) => {
  const m: Record<string, Ext> = {};
  const c: Record<string, Ext> = {};
  for (const message of messages) if (message?.ext) m[message.id] = message.ext;
  for (const chat of chats) if (chat.ext) c[chat.id] = chat.ext;
  if (Object.keys(m).length > 0 || Object.keys(c).length > 0) w.str(JSON.stringify({ m, c }));
};

export const encodeWire3Users = (users: Array<UserLike | Record<string, unknown>>): Buffer => {
  const typedUsers = users as UserLike[];
  const t0 = pickBaseTs(typedUsers[0]?.lastSeen);
  const w = new BinWriter(64 + typedUsers.length * 48);
  w.u8(W3_KIND.USERS);
  w.uvarint(t0);
  w.uvarint(typedUsers.length);
  for (const u of typedUsers) {
    w.id(u.id);
    w.str(u.firstName);
    w.str(u.lastName);
    const lastSeenMs = toMs(u.lastSeen);
    const hasLastSeen = lastSeenMs !== null;
    const hasAvatar = Boolean(u.avatar);
    const hasAbout = Boolean(u.about);
    w.u8(
      (u.isOnline ? 1 : 0) |
        (hasLastSeen ? 2 : 0) |
        (hasAvatar ? 4 : 0) |
        (hasAbout ? 8 : 0),
    );
    if (hasLastSeen) w.svarint(lastSeenMs - t0);
    if (hasAvatar && u.avatar) w.str(u.avatar);
    if (hasAbout && u.about) w.str(u.about);
  }
  return w.toBuffer();
};

export const encodeWire3Chats = (data: {
  chats: ChatInput[];
  users: Record<string, unknown>;
}): Buffer => {
  const userEntries = Object.entries(data.users);
  const firstUser = userEntries[0]?.[1] as UserLike | undefined;
  const t0 = pickBaseTs(data.chats[0]?.lastMessageAt, firstUser?.lastSeen);
  const w = new BinWriter(128 + userEntries.length * 48 + data.chats.length * 96);
  w.u8(W3_KIND.CHATS);
  w.uvarint(t0);

  const userIdxMap = new Map<string, number>();
  w.uvarint(userEntries.length);
  for (let i = 0; i < userEntries.length; i++) {
    const [id, rawUser] = userEntries[i];
    userIdxMap.set(id, i);
    writeSlimUser(w, rawUser as UserLike, t0);
  }

  w.uvarint(data.chats.length);
  for (const chat of data.chats) {
    writeChat(w, chat, t0, userIdxMap);
  }

  writeExt(w, data.chats.map((chat) => chat.lastMessage), data.chats);
  return w.toBuffer();
};

export const encodeWire3Messages = (data: MessagesInput): Buffer => {
  const t0 = pickBaseTs(data.messages[0]?.createdAt);
  const w = new BinWriter(64 + data.messages.length * 64);
  w.u8(W3_KIND.MESSAGES);

  const hasSenders = data.senders !== undefined;
  const hasNextCursor = data.nextCursor !== null;
  w.u8((hasSenders ? 1 : 0) | (hasNextCursor ? 2 : 0));
  w.uvarint(t0);

  const userIdxMap = new Map<string, number>();
  const sendersObj = (data.senders ?? {}) as Record<string, SenderInput>;
  const uList: Array<{ id: string; summary?: SenderInput }> = [];

  for (const [sid, sender] of Object.entries(sendersObj)) {
    userIdxMap.set(sid, uList.length);
    uList.push({ id: sid, summary: sender });
  }
  for (const msg of data.messages) {
    if (!userIdxMap.has(msg.senderId)) {
      userIdxMap.set(msg.senderId, uList.length);
      uList.push({ id: msg.senderId });
    }
  }

  w.uvarint(uList.length);
  for (const entry of uList) {
    w.id(entry.id);
    if (entry.summary) {
      const hasAvatar = Boolean(entry.summary.avatar);
      w.u8(1 | (hasAvatar ? 2 : 0));
      w.str(entry.summary.firstName);
      w.str(entry.summary.lastName);
      if (hasAvatar && entry.summary.avatar) w.str(entry.summary.avatar);
    } else {
      w.u8(0);
    }
  }

  w.uvarint(data.messages.length);
  for (const msg of data.messages) {
    writeMsg(w, msg, t0, userIdxMap);
  }

  if (hasNextCursor && data.nextCursor) {
    writeCursor(w, data.nextCursor, t0);
  }

  writeExt(w, data.messages);
  return w.toBuffer();
};

export const encodeWire3Bootstrap = (data: BootstrapInput): Buffer => {
  if (!data.authenticated) {
    const w = new BinWriter(64);
    w.u8(W3_KIND.BOOTSTRAP_UNAUTH);
    w.str(data.csrfToken);
    return w.toBuffer();
  }

  const userEntries = Object.entries(data.users);
  const firstUser = userEntries[0]?.[1] as UserLike | undefined;
  const t0 = pickBaseTs(
    data.chats[0]?.lastMessageAt,
    data.activeMessages?.messages[0]?.createdAt,
    data.user.lastSeen,
    firstUser?.lastSeen,
  );

  const userIdxMap = new Map<string, number>();
  const usersById = new Map<string, UserLike>();
  for (let i = 0; i < userEntries.length; i++) {
    const [id, rawUser] = userEntries[i];
    userIdxMap.set(id, i);
    usersById.set(id, rawUser as UserLike);
  }

  const meIdx = userIdxMap.get(data.user.id);
  const tableMe = usersById.get(data.user.id);
  const meInUsersTable =
    meIdx !== undefined &&
    Boolean(tableMe) &&
    tableMe!.firstName === data.user.firstName &&
    tableMe!.lastName === data.user.lastName &&
    Boolean(tableMe!.isOnline) === Boolean(data.user.isOnline) &&
    toMs(tableMe!.lastSeen) === toMs(data.user.lastSeen) &&
    (tableMe!.avatar ?? null) === (data.user.avatar ?? null);

  const extraSenders: SenderInput[] = [];
  if (data.activeMessages?.senders) {
    for (const [sid, rawSender] of Object.entries(data.activeMessages.senders)) {
      const sender = rawSender as SenderInput;
      const tableUser = usersById.get(sid);
      if (
        !tableUser ||
        tableUser.firstName !== sender.firstName ||
        tableUser.lastName !== sender.lastName ||
        (tableUser.avatar ?? undefined) !== (sender.avatar ?? undefined)
      ) {
        extraSenders.push(sender);
      }
    }
  }

  const hasActiveChat = data.activeChatId !== null;
  const hasActiveMsgs = data.activeMessages !== null;
  const hasNextCursor = Boolean(data.activeMessages?.nextCursor);
  const hasExtraSenders = extraSenders.length > 0;

  const w = new BinWriter(512);
  w.u8(W3_KIND.BOOTSTRAP_AUTH);
  w.u8(
    (meInUsersTable ? 1 : 0) |
      (hasActiveChat ? 2 : 0) |
      (hasActiveMsgs ? 4 : 0) |
      (hasNextCursor ? 8 : 0) |
      (hasExtraSenders ? 16 : 0),
  );
  w.str(data.csrfToken);
  w.uvarint(t0);

  w.uvarint(userEntries.length);
  for (const [, rawUser] of userEntries) {
    writeSlimUser(w, rawUser as UserLike, t0);
  }

  w.uvarint(data.chats.length);
  for (const chat of data.chats) {
    writeChat(w, chat, t0, userIdxMap);
  }

  if (meInUsersTable && meIdx !== undefined) {
    w.uvarint(meIdx);
    w.str(data.user.email ?? "");
    if (data.user.about != null) {
      w.u8(1);
      w.str(data.user.about);
    } else {
      w.u8(0);
    }
  } else {
    w.id(data.user.id);
    w.str(data.user.firstName);
    w.str(data.user.lastName);
    w.str(data.user.email ?? "");
    const lastSeenMs = toMs(data.user.lastSeen);
    const hasLastSeen = lastSeenMs !== null;
    const hasAvatar = data.user.avatar != null;
    const hasAbout = data.user.about != null;
    w.u8(
      (data.user.isOnline ? 1 : 0) |
        (hasLastSeen ? 2 : 0) |
        (hasAvatar ? 4 : 0) |
        (hasAbout ? 8 : 0),
    );
    if (hasLastSeen) w.svarint(lastSeenMs - t0);
    if (hasAvatar && data.user.avatar != null) w.str(data.user.avatar);
    if (hasAbout && data.user.about != null) w.str(data.user.about);
  }

  if (hasActiveChat && data.activeChatId) {
    const activeIdx = data.chats.findIndex((c) => c.id === data.activeChatId);
    if (activeIdx >= 0) {
      w.uvarint(activeIdx + 1);
    } else {
      w.u8(0);
      w.id(data.activeChatId);
    }
  }

  if (hasActiveMsgs && data.activeMessages) {
    w.uvarint(data.activeMessages.messages.length);
    for (const msg of data.activeMessages.messages) {
      writeMsg(w, msg, t0, userIdxMap);
    }
    if (hasNextCursor && data.activeMessages.nextCursor) {
      writeCursor(w, data.activeMessages.nextCursor, t0);
    }
    if (hasExtraSenders) {
      w.uvarint(extraSenders.length);
      for (const s of extraSenders) {
        w.id(s.id);
        w.str(s.firstName);
        w.str(s.lastName);
        if (s.avatar) {
          w.u8(1);
          w.str(s.avatar);
        } else {
          w.u8(0);
        }
      }
    }
  }

  writeExt(
    w,
    [...data.chats.map((chat) => chat.lastMessage), ...(data.activeMessages?.messages ?? [])],
    data.chats,
  );
  return w.toBuffer();
};

export const encodeWire3MessageAck = (message: FormattedMessage): Buffer => {
  const tsMs = toMs(message.createdAt) ?? Date.now();
  if (message.type === "TEXT" && !message.media && !message.ext && UUID_RE.test(message.id)) {
    const w = new BinWriter(24);
    w.u8(W3_KIND.MSG_ACK_TEXT);
    w.uuid16(message.id);
    w.uvarint(tsMs);
    w.u8(msgStatusIdx(message.status));
    return w.toBuffer();
  }

  const w = new BinWriter(128);
  w.u8(W3_KIND.MSG_ACK_FULL);
  w.id(message.id);
  const hasChatId = Boolean(message.chatId);
  const hasClientId = Boolean(message.clientMessageId);
  const hasMedia = Boolean(message.media);
  const hasSender = Boolean(message.sender);
  w.u8(
    (msgStatusIdx(message.status) & 0x7) |
      ((msgTypeIdx(message.type) & 0x7) << 3) |
      (hasChatId ? 64 : 0) |
      (hasClientId ? 128 : 0),
  );
  w.u8((hasMedia ? 1 : 0) | (hasSender ? 2 : 0));
  if (hasChatId && message.chatId) w.id(message.chatId);
  w.id(message.senderId);
  w.str(message.content);
  w.uvarint(tsMs);
  if (hasClientId && message.clientMessageId) w.str(message.clientMessageId);
  if (hasMedia && message.media) writeMedia(w, message.media);
  if (hasSender && message.sender) {
    const sender = message.sender as SenderInput;
    w.str(sender.firstName);
    w.str(sender.lastName);
    if (sender.avatar) {
      w.u8(1);
      w.str(sender.avatar);
    } else {
      w.u8(0);
    }
  }
  writeExt(w, [message]);
  return w.toBuffer();
};
