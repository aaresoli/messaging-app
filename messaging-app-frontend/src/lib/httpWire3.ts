import type {
  BootstrapResponse,
  Chat,
  ChatExt,
  ChatsResponse,
  Message,
  MessageExt,
  MessagesPage,
  SenderSummary,
  User,
  UsersMap,
} from "../types";

const MSG_TYPES: Message["type"][] = ["TEXT", "IMAGE", "VIDEO", "AUDIO", "FILE"];
const MSG_STATUSES: Message["status"][] = ["SENT", "DELIVERED", "READ", "SENDING", "FAILED"];

const W3_KIND = {
  USERS: 0x30,
  CHATS: 0x31,
  MESSAGES: 0x32,
  BOOTSTRAP_UNAUTH: 0x33,
  BOOTSTRAP_AUTH: 0x34,
  MSG_ACK_TEXT: 0x35,
  MSG_ACK_FULL: 0x36,
} as const;

const textDecoder = new TextDecoder();

const HEX_TABLE = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

class BinReader {
  private buf: Uint8Array;
  private pos = 0;

  constructor(buf: Uint8Array) {
    this.buf = buf;
  }

  get remaining(): number {
    return this.buf.length - this.pos;
  }

  // Responses come from the network, so every read checks the bounds first.
  private take(length: number): number {
    if (!(length <= this.buf.length - this.pos)) throw new Error("Truncated response");
    const start = this.pos;
    this.pos += length;
    return start;
  }

  private text(length: number): string {
    const start = this.take(length);
    return textDecoder.decode(this.buf.subarray(start, start + length));
  }

  u8(): number {
    return this.buf[this.take(1)];
  }

  uvarint(): number {
    let res = 0;
    let mul = 1;
    for (;;) {
      const b = this.u8();
      res += (b & 0x7f) * mul;
      if (res > Number.MAX_SAFE_INTEGER) throw new Error("Number too large");
      if ((b & 0x80) === 0) return res;
      mul *= 128;
      if (mul > Number.MAX_SAFE_INTEGER) throw new Error("Number too long");
    }
  }

  svarint(): number {
    const u = this.uvarint();
    return u % 2 === 0 ? u / 2 : -((u + 1) / 2);
  }

  str(): string {
    return this.text(this.uvarint());
  }

  uuid16(): string {
    const p = this.take(16);
    const b = this.buf;
    return (
      HEX_TABLE[b[p]] +
      HEX_TABLE[b[p + 1]] +
      HEX_TABLE[b[p + 2]] +
      HEX_TABLE[b[p + 3]] +
      "-" +
      HEX_TABLE[b[p + 4]] +
      HEX_TABLE[b[p + 5]] +
      "-" +
      HEX_TABLE[b[p + 6]] +
      HEX_TABLE[b[p + 7]] +
      "-" +
      HEX_TABLE[b[p + 8]] +
      HEX_TABLE[b[p + 9]] +
      "-" +
      HEX_TABLE[b[p + 10]] +
      HEX_TABLE[b[p + 11]] +
      HEX_TABLE[b[p + 12]] +
      HEX_TABLE[b[p + 13]] +
      HEX_TABLE[b[p + 14]] +
      HEX_TABLE[b[p + 15]]
    );
  }

  id(): string {
    const tag = this.uvarint();
    if (tag === 0) return this.uuid16();
    return this.text(tag - 1);
  }
}

const readSlimUser = (r: BinReader, t0: number): User => {
  const id = r.id();
  const firstName = r.str();
  const lastName = r.str();
  const flags = r.u8();
  const user: User = {
    id,
    firstName,
    lastName,
    isOnline: (flags & 1) !== 0,
  };
  if ((flags & 2) !== 0) {
    user.lastSeen = new Date(t0 + r.svarint()).toISOString();
  }
  if ((flags & 4) !== 0) {
    user.avatar = r.str();
  }
  return user;
};

const readMedia = (r: BinReader): NonNullable<Message["media"]> => {
  const url = r.str();
  const mFlags = r.u8();
  const media: NonNullable<Message["media"]> = { url };
  if ((mFlags & 1) !== 0) {
    media.mimeType = (mFlags & 2) !== 0 ? r.str() : null;
  }
  if ((mFlags & 4) !== 0) {
    media.size = (mFlags & 8) !== 0 ? r.uvarint() : null;
  }
  return media;
};

const readMsg = (r: BinReader, t0: number, userIds: string[]): Message => {
  const id = r.id();
  const senderRef = r.uvarint();
  const senderId = senderRef === 0 ? r.id() : (userIds[senderRef - 1] ?? "");
  const content = r.str();
  const createdAt = new Date(t0 + r.svarint()).toISOString();
  const flags = r.u8();
  const status = MSG_STATUSES[flags & 0x7] ?? "SENT";
  const type = MSG_TYPES[(flags >> 3) & 0x7] ?? "TEXT";
  const msg: Message = { id, senderId, content, type, status, createdAt };
  if ((flags & 64) !== 0) msg.clientMessageId = r.str();
  if ((flags & 128) !== 0) msg.media = readMedia(r);
  return msg;
};

const readChat = (r: BinReader, t0: number, userIds: string[]): Chat => {
  const id = r.id();
  const name = r.str();
  const flags = r.u8();
  const isGroup = (flags & 1) !== 0;
  const hasLastMsg = (flags & 2) !== 0;
  const lastMessageAt = new Date(t0 + r.svarint()).toISOString();
  const unreadCount = r.uvarint();
  const memberLen = r.uvarint();
  const memberIds: string[] = [];
  for (let i = 0; i < memberLen; i++) {
    const ref = r.uvarint();
    memberIds.push(ref === 0 ? r.id() : (userIds[ref - 1] ?? ""));
  }
  const lastMessage = hasLastMsg ? readMsg(r, t0, userIds) : null;
  return { id, name, isGroup, lastMessageAt, unreadCount, memberIds, lastMessage };
};

const readCursor = (r: BinReader, t0: number): string => {
  const tag = r.u8();
  if (tag === 1) {
    const ms = t0 + r.svarint();
    const id = r.id();
    return `${ms}_${id}`;
  }
  return r.id();
};

const readExt = (r: BinReader, messages: Array<Message | null>, chats: Chat[] = []) => {
  if (r.remaining === 0) return;
  const { m, c } = JSON.parse(r.str()) as {
    m: Record<string, MessageExt>;
    c: Record<string, ChatExt>;
  };
  for (const message of messages) if (message && m[message.id]) message.ext = m[message.id];
  for (const chat of chats) if (c[chat.id]) chat.ext = c[chat.id];
};

export const decodeWire3 = <T>(buf: Uint8Array): T => {
  const r = new BinReader(buf);
  const kind = r.u8();

  if (kind === W3_KIND.USERS) {
    const t0 = r.uvarint();
    const count = r.uvarint();
    const users: User[] = [];
    for (let i = 0; i < count; i++) {
      const id = r.id();
      const firstName = r.str();
      const lastName = r.str();
      const flags = r.u8();
      const user: User = {
        id,
        firstName,
        lastName,
        isOnline: (flags & 1) !== 0,
      };
      if ((flags & 2) !== 0) user.lastSeen = new Date(t0 + r.svarint()).toISOString();
      if ((flags & 4) !== 0) user.avatar = r.str();
      if ((flags & 8) !== 0) user.about = r.str();
      users.push(user);
    }
    return { users } as T;
  }

  if (kind === W3_KIND.CHATS) {
    const t0 = r.uvarint();
    const userCount = r.uvarint();
    const users: UsersMap = {};
    const userIds: string[] = [];
    for (let i = 0; i < userCount; i++) {
      const u = readSlimUser(r, t0);
      userIds.push(u.id);
      users[u.id] = u;
    }
    const chatCount = r.uvarint();
    const chats: Chat[] = [];
    for (let i = 0; i < chatCount; i++) {
      chats.push(readChat(r, t0, userIds));
    }
    readExt(r, chats.map((chat) => chat.lastMessage), chats);
    return { chats, users } satisfies ChatsResponse as T;
  }

  if (kind === W3_KIND.MESSAGES) {
    const mFlags = r.u8();
    const hasSenders = (mFlags & 1) !== 0;
    const hasNextCursor = (mFlags & 2) !== 0;
    const t0 = r.uvarint();
    const uCount = r.uvarint();
    const userIds: string[] = [];
    const senders: Record<string, SenderSummary> | undefined = hasSenders ? {} : undefined;
    for (let i = 0; i < uCount; i++) {
      const id = r.id();
      userIds.push(id);
      const entryFlags = r.u8();
      if ((entryFlags & 1) !== 0 && senders) {
        const firstName = r.str();
        const lastName = r.str();
        const summary: SenderSummary = { id, firstName, lastName };
        if ((entryFlags & 2) !== 0) summary.avatar = r.str();
        senders[id] = summary;
      }
    }
    const msgCount = r.uvarint();
    const messages: Message[] = [];
    for (let i = 0; i < msgCount; i++) {
      messages.push(readMsg(r, t0, userIds));
    }
    const nextCursor = hasNextCursor ? readCursor(r, t0) : null;
    readExt(r, messages);
    const out: MessagesPage = {
      messages,
      ...(senders !== undefined ? { senders } : {}),
      nextCursor,
    };
    return out as T;
  }

  if (kind === W3_KIND.BOOTSTRAP_UNAUTH) {
    const csrfToken = r.str();
    return { authenticated: false, csrfToken } satisfies BootstrapResponse as T;
  }

  if (kind === W3_KIND.BOOTSTRAP_AUTH) {
    const bFlags = r.u8();
    const meInUsersTable = (bFlags & 1) !== 0;
    const hasActiveChat = (bFlags & 2) !== 0;
    const hasActiveMsgs = (bFlags & 4) !== 0;
    const hasNextCursor = (bFlags & 8) !== 0;
    const hasExtraSenders = (bFlags & 16) !== 0;

    const csrfToken = r.str();
    const t0 = r.uvarint();

    const userCount = r.uvarint();
    const users: UsersMap = {};
    const userIds: string[] = [];
    for (let i = 0; i < userCount; i++) {
      const u = readSlimUser(r, t0);
      userIds.push(u.id);
      users[u.id] = u;
    }

    const chatCount = r.uvarint();
    const chats: Chat[] = [];
    for (let i = 0; i < chatCount; i++) {
      chats.push(readChat(r, t0, userIds));
    }

    let user: User;
    if (meInUsersTable) {
      const meIdx = r.uvarint();
      const base = users[userIds[meIdx]];
      const email = r.str();
      const hasAbout = r.u8() !== 0;
      const about = hasAbout ? r.str() : null;
      user = {
        id: base.id,
        firstName: base.firstName,
        lastName: base.lastName,
        email,
        avatar: base.avatar ?? null,
        about,
        isOnline: Boolean(base.isOnline),
      };
      if (base.lastSeen !== undefined) user.lastSeen = base.lastSeen;
    } else {
      const id = r.id();
      const firstName = r.str();
      const lastName = r.str();
      const email = r.str();
      const flags = r.u8();
      const lastSeen = (flags & 2) !== 0 ? new Date(t0 + r.svarint()).toISOString() : undefined;
      const avatar = (flags & 4) !== 0 ? r.str() : null;
      const about = (flags & 8) !== 0 ? r.str() : null;
      user = {
        id,
        firstName,
        lastName,
        email,
        avatar,
        about,
        isOnline: (flags & 1) !== 0,
      };
      if (lastSeen !== undefined) user.lastSeen = lastSeen;
    }

    let activeChatId: string | null = null;
    if (hasActiveChat) {
      const ref = r.uvarint();
      activeChatId = ref === 0 ? r.id() : (chats[ref - 1]?.id ?? null);
    }

    let activeMessages: MessagesPage | null = null;
    if (hasActiveMsgs) {
      const msgCount = r.uvarint();
      const messages: Message[] = [];
      for (let i = 0; i < msgCount; i++) {
        messages.push(readMsg(r, t0, userIds));
      }
      const nextCursor = hasNextCursor ? readCursor(r, t0) : null;
      const extraMap = new Map<string, SenderSummary>();
      if (hasExtraSenders) {
        const extraCount = r.uvarint();
        for (let i = 0; i < extraCount; i++) {
          const id = r.id();
          const firstName = r.str();
          const lastName = r.str();
          const hasAvatar = r.u8() !== 0;
          const summary: SenderSummary = { id, firstName, lastName };
          if (hasAvatar) summary.avatar = r.str();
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

    readExt(
      r,
      [...chats.map((chat) => chat.lastMessage), ...(activeMessages?.messages ?? [])],
      chats,
    );
    return {
      authenticated: true,
      csrfToken,
      user,
      chats,
      users,
      activeChatId,
      activeMessages,
    } satisfies BootstrapResponse as T;
  }

  if (kind === W3_KIND.MSG_ACK_TEXT) {
    const id = r.uuid16();
    const createdAt = new Date(r.uvarint()).toISOString();
    const status = MSG_STATUSES[r.u8() & 0x7] ?? "SENT";
    return {
      message: {
        id,
        createdAt,
        status,
        type: "TEXT",
      },
    } as T;
  }

  if (kind === W3_KIND.MSG_ACK_FULL) {
    const id = r.id();
    const flags = r.u8();
    const flags2 = r.u8();
    const status = MSG_STATUSES[flags & 0x7] ?? "SENT";
    const type = MSG_TYPES[(flags >> 3) & 0x7] ?? "TEXT";
    const hasChatId = (flags & 64) !== 0;
    const hasClientId = (flags & 128) !== 0;
    const hasMedia = (flags2 & 1) !== 0;
    const hasSender = (flags2 & 2) !== 0;

    const chatId = hasChatId ? r.id() : undefined;
    const senderId = r.id();
    const content = r.str();
    const createdAt = new Date(r.uvarint()).toISOString();
    const msg: Message = { id, senderId, content, type, status, createdAt };
    if (chatId) msg.chatId = chatId;
    if (hasClientId) msg.clientMessageId = r.str();
    if (hasMedia) msg.media = readMedia(r);
    if (hasSender) {
      const firstName = r.str();
      const lastName = r.str();
      const hasAvatar = r.u8() !== 0;
      const sender: SenderSummary = { id: senderId, firstName, lastName };
      if (hasAvatar) sender.avatar = r.str();
      msg.sender = sender;
    }
    readExt(r, [msg]);
    return { message: msg } as T;
  }

  throw new Error(`Unsupported x-w3 packet kind: ${kind}`);
};
