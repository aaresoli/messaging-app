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

export type ChatMember = {
  id: string;
  role: "OWNER" | "MEMBER";
  joinedAt: string;
  lastReadAt?: string | null;
  unreadCount: number;
  user: User;
};

export type Message = {
  id: string;
  chatId: string;
  senderId: string;
  content: string;
  type: "TEXT" | "IMAGE" | "VIDEO" | "AUDIO" | "FILE";
  status: "SENDING" | "SENT" | "DELIVERED" | "READ" | "FAILED";
  clientMessageId?: string | null;
  createdAt: string;
  updatedAt?: string;
  media?: {
    url: string;
    publicId?: string | null;
    mimeType?: string | null;
    size?: number | null;
  } | null;
  sender?: User;
};

export type Chat = {
  id: string;
  name: string;
  isGroup: boolean;
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string;
  unreadCount: number;
  members: ChatMember[];
  lastMessage: Message | null;
};

export type MessagesPage = {
  messages: Message[];
  nextCursor: string | null;
};
