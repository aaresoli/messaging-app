export type User = {
  id: string;
  firstName: string;
  lastName: string;
  email?: string;
  avatar?: string | null;
  about?: string | null;
  isOnline?: boolean;
  lastSeen?: string;
};

export type SenderSummary = Pick<User, "id" | "firstName" | "lastName" | "avatar">;

export type UsersMap = Record<string, User>;

// Fields added after the compact wire formats were fixed. Each feature adds its own here.
export type MessageExt = {
  /** Goes up with every edit, deletion and reaction. */
  revision?: number;
  edited?: true;
  deleted?: true;
  replyTo?: { id: string; senderId: string; type: Message["type"]; content: string; deleted?: true };
  reactions?: Array<{ emoji: string; userIds: string[] }>;
};
export type ChatExt = {
  [key: string]: unknown;
  // The signed-in person's own settings for the chat. Left out when off.
  pinned?: boolean;
  muted?: boolean;
  archived?: boolean;
};

export type Message = {
  id: string;
  chatId?: string;
  senderId: string;
  content: string;
  type: "TEXT" | "IMAGE" | "VIDEO" | "AUDIO" | "FILE";
  status: "SENDING" | "SENT" | "DELIVERED" | "READ" | "FAILED";
  clientMessageId?: string | null;
  createdAt: string;
  media?: {
    url: string;
    mimeType?: string | null;
    size?: number | null;
  } | null;
  sender?: SenderSummary;
  ext?: MessageExt;
};

export type Chat = {
  id: string;
  name: string;
  isGroup: boolean;
  lastMessageAt: string;
  unreadCount: number;
  memberIds: string[];
  lastMessage: Message | null;
  ext?: ChatExt;
};

export type ChatsResponse = {
  chats: Chat[];
  users: UsersMap;
};

export type MessagesPage = {
  messages: Message[];
  senders?: Record<string, SenderSummary>;
  nextCursor: string | null;
};

export type BootstrapResponse =
  | {
      authenticated: false;
      csrfToken: string;
    }
  | {
      authenticated: true;
      csrfToken: string;
      user: User;
      chats: Chat[];
      users: UsersMap;
      activeChatId: string | null;
      activeMessages: MessagesPage | null;
    };
