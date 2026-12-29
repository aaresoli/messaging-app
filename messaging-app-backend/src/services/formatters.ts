import { messageExt, type MessageExtSource } from "./messageExt.js";

export type UserLike = {
  id: string;
  firstName: string;
  lastName: string;
  email?: string | null;
  avatar?: string | null;
  about?: string | null;
  isOnline?: boolean;
  lastSeen?: Date | string;
};

// Fields added after the compact wire formats were fixed. They travel as JSON at the end of a response.
export type Ext = Record<string, unknown>;

export type MessageLike = {
  id: string;
  chatId?: string;
  senderId: string;
  content: string;
  type: string;
  status: string;
  clientMessageId?: string | null;
  createdAt: Date | string;
  mediaUrl?: string | null;
  mediaPublicId?: string | null;
  mediaMimeType?: string | null;
  mediaSize?: number | null;
  sender?: UserLike | null;
  ext?: Ext | null;
} & MessageExtSource;

export const formatUser = (user: UserLike) => ({
  id: user.id,
  firstName: user.firstName,
  lastName: user.lastName,
  email: user.email ?? "",
  avatar: user.avatar ?? null,
  about: user.about ?? null,
  isOnline: Boolean(user.isOnline),
  lastSeen: user.lastSeen,
});

export const formatListUser = (user: UserLike) => {
  const out: Record<string, unknown> = {
    id: user.id,
    firstName: user.firstName,
    lastName: user.lastName,
    isOnline: Boolean(user.isOnline),
    lastSeen: user.lastSeen,
  };
  if (user.avatar) out.avatar = user.avatar;
  if (user.about) out.about = user.about;
  return out;
};

export const formatSlimUser = (user: UserLike) => {
  const out: Record<string, unknown> = {
    id: user.id,
    firstName: user.firstName,
    lastName: user.lastName,
    isOnline: Boolean(user.isOnline),
    lastSeen: user.lastSeen,
  };
  if (user.avatar) out.avatar = user.avatar;
  return out;
};

export const formatSenderSummary = (user: UserLike) => {
  const out: Record<string, unknown> = {
    id: user.id,
    firstName: user.firstName,
    lastName: user.lastName,
  };
  if (user.avatar) out.avatar = user.avatar;
  return out;
};

export type FormattedMessage = {
  id: string;
  senderId: string;
  content: string;
  type: string;
  status: string;
  createdAt: Date | string;
  chatId?: string;
  clientMessageId?: string;
  media?: {
    url: string;
    mimeType: string | null | undefined;
    size: number | null | undefined;
  };
  sender?: Record<string, unknown>;
  ext?: Ext;
};

export const formatMessage = (
  message: MessageLike,
  options: { includeChatId?: boolean; includeSender?: boolean } = {
    includeChatId: true,
    includeSender: true,
  },
): FormattedMessage => {
  const out: FormattedMessage = {
    id: message.id,
    senderId: message.senderId,
    content: message.content,
    type: message.type,
    status: message.status,
    createdAt: message.createdAt,
  };
  if (options.includeChatId && message.chatId) {
    out.chatId = message.chatId;
  }
  if (message.clientMessageId) {
    out.clientMessageId = message.clientMessageId;
  }
  if (message.mediaUrl) {
    out.media = {
      url: message.mediaUrl,
      mimeType: message.mediaMimeType,
      size: message.mediaSize,
    };
  }
  if (options.includeSender && message.sender) {
    out.sender = formatSenderSummary(message.sender);
  }
  // Raw SQL builds `ext` itself. A Prisma row has the columns instead.
  const ext = message.ext ?? messageExt(message);
  if (ext && Object.keys(ext).length > 0) out.ext = ext;
  return out;
};

export const computeChatName = (
  explicitName: string | null | undefined,
  members: UserLike[],
  currentUserId: string,
) => {
  if (explicitName) return explicitName;
  const others = members.filter((m) => m.id !== currentUserId);
  if (others.length === 1) return `${others[0].firstName} ${others[0].lastName}`;
  return others.map((m) => m.firstName).join(", ") || "Saved chat";
};

export type ChatSettings = { pinned?: boolean; muted?: boolean; archived?: boolean };

/** One person's own settings for a chat, with the ones that are off left out. */
export const chatSettingsExt = (settings: ChatSettings | null | undefined): Ext => ({
  ...(settings?.pinned ? { pinned: true } : {}),
  ...(settings?.muted ? { muted: true } : {}),
  ...(settings?.archived ? { archived: true } : {}),
});

/** Adds `ext` to a chat only when there is something in it. */
export const withExt = (ext: Ext): { ext?: Ext } => (Object.keys(ext).length > 0 ? { ext } : {});

export const formatChat = (chat: any, currentUserId: string) => {
  const memberUsers: UserLike[] =
    chat.members?.map((member: any) => member.user).filter(Boolean) ?? [];
  const currentMembership = chat.members?.find(
    (member: any) => (member.userId ?? member.user?.id) === currentUserId,
  );
  const users: Record<string, unknown> = {};
  const memberIds: string[] = [];
  for (const u of memberUsers) {
    memberIds.push(u.id);
    users[u.id] = formatSlimUser(u);
  }

  return {
    chat: {
      id: chat.id,
      name: computeChatName(chat.name, memberUsers, currentUserId),
      isGroup: Boolean(chat.isGroup),
      lastMessageAt: chat.lastMessageAt,
      unreadCount: currentMembership?.unreadCount ?? 0,
      memberIds,
      lastMessage: chat.messages?.[0]
        ? formatMessage(chat.messages[0], {
            includeChatId: false,
            includeSender: false,
          })
        : null,
      ...withExt(chatSettingsExt(currentMembership)),
    },
    users,
  };
};
