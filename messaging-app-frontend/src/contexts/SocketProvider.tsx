import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { io, type Socket } from "socket.io-client";
import { useAuth } from "./AuthProvider";
import { apiFetch } from "../lib/api";
import { shouldEmitTyping } from "../lib/messages";
import type { Chat, Message, MessagesPage, User, UsersMap } from "../types";

type MessagesInfiniteData = {
  pages: MessagesPage[];
  pageParams: unknown[];
};

type SocketStatusState = {
  connected: boolean;
  status: "connecting" | "connected" | "disconnected" | "error";
  lastError: string | null;
};

type SocketActions = {
  joinChat: (chatId: string) => void;
  leaveChat: (chatId: string) => void;
  startTyping: (chatId: string) => void;
  stopTyping: (chatId: string) => void;
  sendTextMessage: (input: {
    chatId: string;
    content: string;
    clientMessageId: string;
  }) => Promise<{ id: string; createdAt: string; status: Message["status"] }>;
  markChatRead: (chatId: string) => void;
};

const SocketActionsContext = createContext<SocketActions | null>(null);
const SocketStatusContext = createContext<SocketStatusState | null>(null);
const SocketTypingContext = createContext<Record<string, string[]>>({});
const SocketReadContext = createContext<Record<string, Record<string, string>>>({});

const SOCKET_URL =
  import.meta.env.VITE_SOCKET_URL ??
  import.meta.env.VITE_API_URL ??
  "http://localhost:3000";

const EMPTY_STRING_ARRAY: string[] = [];
const EMPTY_READ_MAP: Record<string, string> = {};

const upsertMessage = (messages: Message[] | undefined, message: Message) => {
  if (!messages) return [message];
  const index = messages.findIndex(
    (item) =>
      item.id === message.id ||
      (message.clientMessageId &&
        item.clientMessageId === message.clientMessageId),
  );
  if (index === -1) return [...messages, message];
  const copy = [...messages];
  copy[index] = message;
  return copy;
};

export const moveChatToTopOrUpdate = (
  chats: Chat[] | undefined,
  chatId: string,
  updater: (chat: Chat) => Chat,
) => {
  if (!chats || chats.length === 0) return chats;
  const idx = chats.findIndex((c) => c.id === chatId);
  if (idx === -1) return chats;
  const updated = updater(chats[idx]);
  if (idx === 0) {
    const copy = [...chats];
    copy[0] = updated;
    return copy;
  }
  const copy = new Array<Chat>(chats.length);
  copy[0] = updated;
  let pos = 1;
  for (let i = 0; i < chats.length; i++) {
    if (i !== idx) copy[pos++] = chats[i];
  }
  return copy;
};

export const SocketProvider = ({ children }: { children: ReactNode }) => {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const socketRef = useRef<Socket | null>(null);
  const typingTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );
  const lastTypingSentAtRef = useRef<Map<string, number>>(new Map());
  const joinedChatRef = useRef<string | null>(null);

  const [statusState, setStatusState] = useState<SocketStatusState>({
    connected: false,
    status: "disconnected",
    lastError: null,
  });
  const [typingByChat, setTypingByChat] = useState<Record<string, string[]>>({});
  const [lastReadByChat, setLastReadByChat] = useState<
    Record<string, Record<string, string>>
  >({});

  useEffect(() => {
    if (!user) return;

    const typingTimers = typingTimersRef.current;
    setStatusState({ connected: false, status: "connecting", lastError: null });

    const socket = io(SOCKET_URL, {
      withCredentials: true,
      transports: ["websocket", "polling"],
      reconnection: true,
      reconnectionAttempts: Infinity,
    });
    socketRef.current = socket;

    socket.on("connect", () => {
      setStatusState({ connected: true, status: "connected", lastError: null });
      if (joinedChatRef.current) {
        socket.emit("chat:join", { chatId: joinedChatRef.current });
      }
    });
    socket.on("disconnect", () => {
      setStatusState((prev) => ({
        ...prev,
        connected: false,
        status: "disconnected",
      }));
    });
    socket.on("connect_error", (error) => {
      setStatusState({
        connected: false,
        status: "error",
        lastError: error.message,
      });
    });
    socket.io.on("reconnect_attempt", () => {
      setStatusState((prev) => ({ ...prev, status: "connecting" }));
    });

    const applyIncomingMessage = (
      chatId: string,
      message: Message,
      incrementUnread: boolean,
    ) => {
      if (message.sender) {
        const sender = message.sender;
        queryClient.setQueryData<UsersMap>(["usersMap"], (old) => {
          if (old?.[sender.id]) return old;
          return { ...(old ?? {}), [sender.id]: sender as User };
        });
      }

      queryClient.setQueryData<MessagesInfiniteData>(
        ["messages", chatId],
        (old) => {
          if (!old) return old;
          const pages = [...old.pages];
          const lastPage = pages[pages.length - 1] ?? {
            messages: [],
            nextCursor: null,
          };
          pages[pages.length - 1] = {
            ...lastPage,
            messages: upsertMessage(lastPage.messages, message),
          };
          return { ...old, pages };
        },
      );

      queryClient.setQueryData<Chat[]>(["chats"], (old) =>
        moveChatToTopOrUpdate(old, chatId, (chat) => ({
          ...chat,
          lastMessage: message,
          lastMessageAt: message.createdAt,
          unreadCount:
            incrementUnread && message.senderId !== user.id
              ? chat.unreadCount + 1
              : chat.unreadCount,
        })),
      );
    };

    socket.on("message:new", (message: Message) => {
      if (!message.chatId) return;
      applyIncomingMessage(message.chatId, message, false);
    });

    socket.on(
      "chat:updated",
      ({ chatId, lastMessage }: { chatId: string; lastMessage: Message }) => {
        applyIncomingMessage(chatId, lastMessage, true);
      },
    );

    socket.on(
      "presence:update",
      ({
        userId,
        isOnline,
        lastSeen,
      }: {
        userId: string;
        isOnline: boolean;
        lastSeen: string;
      }) => {
        queryClient.setQueryData<UsersMap>(["usersMap"], (old) => {
          if (!old?.[userId]) return old;
          return {
            ...old,
            [userId]: { ...old[userId], isOnline, lastSeen },
          };
        });
      },
    );

    socket.on(
      "typing:start",
      ({ chatId, userId }: { chatId: string; userId: string }) => {
        if (userId === user.id) return;
        const timerKey = `${chatId}:${userId}`;
        const existingTimer = typingTimersRef.current.get(timerKey);
        if (existingTimer) clearTimeout(existingTimer);

        setTypingByChat((current) => {
          const prevList = current[chatId] ?? EMPTY_STRING_ARRAY;
          if (prevList.includes(userId)) return current;
          return { ...current, [chatId]: [...prevList, userId] };
        });

        typingTimersRef.current.set(
          timerKey,
          setTimeout(() => {
            typingTimersRef.current.delete(timerKey);
            setTypingByChat((current) => {
              const prevList = current[chatId];
              if (!prevList?.includes(userId)) return current;
              return {
                ...current,
                [chatId]: prevList.filter((id) => id !== userId),
              };
            });
          }, 3500),
        );
      },
    );

    socket.on(
      "typing:stop",
      ({ chatId, userId }: { chatId: string; userId: string }) => {
        const timerKey = `${chatId}:${userId}`;
        const existingTimer = typingTimersRef.current.get(timerKey);
        if (existingTimer) clearTimeout(existingTimer);
        typingTimersRef.current.delete(timerKey);
        setTypingByChat((current) => {
          const prevList = current[chatId];
          if (!prevList?.includes(userId)) return current;
          return {
            ...current,
            [chatId]: prevList.filter((id) => id !== userId),
          };
        });
      },
    );

    socket.on(
      "message:read",
      ({
        chatId,
        userId,
        readAt,
      }: {
        chatId: string;
        userId: string;
        readAt: string;
      }) => {
        setLastReadByChat((current) => ({
          ...current,
          [chatId]: {
            ...(current[chatId] ?? {}),
            [userId]: readAt,
          },
        }));
      },
    );

    socket.on("sync:needed", () => {
      void queryClient.invalidateQueries({ queryKey: ["chats"] });
    });

    return () => {
      setStatusState({
        connected: false,
        status: "disconnected",
        lastError: null,
      });
      socket.disconnect();
      socketRef.current = null;
      typingTimers.forEach(clearTimeout);
      typingTimers.clear();
      setTypingByChat({});
    };
  }, [queryClient, user]);

  const joinChat = useCallback((chatId: string) => {
    joinedChatRef.current = chatId;
    if (socketRef.current?.connected) {
      socketRef.current.emit("chat:join", { chatId });
    }
  }, []);

  const leaveChat = useCallback((chatId: string) => {
    if (joinedChatRef.current === chatId) {
      joinedChatRef.current = null;
    }
    if (socketRef.current?.connected) {
      socketRef.current.emit("chat:leave", { chatId });
    }
  }, []);

  const startTyping = useCallback((chatId: string) => {
    const now = Date.now();
    const lastSentAt = lastTypingSentAtRef.current.get(chatId);
    if (!shouldEmitTyping(lastSentAt, now)) return;
    lastTypingSentAtRef.current.set(chatId, now);
    socketRef.current?.emit("typing:start", { chatId });
  }, []);

  const stopTyping = useCallback((chatId: string) => {
    lastTypingSentAtRef.current.delete(chatId);
    socketRef.current?.emit("typing:stop", { chatId });
  }, []);

  const sendTextMessage = useCallback(
    async ({
      chatId,
      content,
      clientMessageId,
    }: {
      chatId: string;
      content: string;
      clientMessageId: string;
    }) => {
      const sock = socketRef.current;
      if (sock?.connected) {
        return new Promise<{
          id: string;
          createdAt: string;
          status: Message["status"];
        }>((resolve, reject) => {
          sock.emit(
            "message:new",
            { chatId, content, clientMessageId },
            (ack: {
              ok: boolean;
              id?: string;
              createdAt?: string;
              status?: Message["status"];
              message?: string;
            }) => {
              if (ack?.ok && ack.id && ack.createdAt && ack.status) {
                resolve({
                  id: ack.id,
                  createdAt: ack.createdAt,
                  status: ack.status,
                });
              } else {
                reject(new Error(ack?.message ?? "Message failed"));
              }
            },
          );
        });
      }

      const res = await apiFetch<{ message: Message }>(
        `/api/chats/${chatId}/messages`,
        {
          method: "POST",
          body: { content, type: "TEXT", clientMessageId },
        },
      );
      return {
        id: res.message.id,
        createdAt: res.message.createdAt,
        status: res.message.status,
      };
    },
    [],
  );

  const markChatRead = useCallback(
    (chatId: string) => {
      const clearUnread = () => {
        queryClient.setQueryData<Chat[]>(["chats"], (old) =>
          old?.map((chat) =>
            chat.id === chatId && chat.unreadCount > 0
              ? { ...chat, unreadCount: 0 }
              : chat,
          ),
        );
      };

      const sock = socketRef.current;
      if (sock?.connected) {
        clearUnread();
        sock.emit("message:read", { chatId });
        return;
      }

      void apiFetch<void>(`/api/chats/${chatId}/read`, { method: "POST" }).then(
        clearUnread,
      );
    },
    [queryClient],
  );

  const actions = useMemo<SocketActions>(
    () => ({
      joinChat,
      leaveChat,
      startTyping,
      stopTyping,
      sendTextMessage,
      markChatRead,
    }),
    [
      joinChat,
      leaveChat,
      markChatRead,
      sendTextMessage,
      startTyping,
      stopTyping,
    ],
  );

  return (
    <SocketActionsContext.Provider value={actions}>
      <SocketStatusContext.Provider value={statusState}>
        <SocketTypingContext.Provider value={typingByChat}>
          <SocketReadContext.Provider value={lastReadByChat}>
            {children}
          </SocketReadContext.Provider>
        </SocketTypingContext.Provider>
      </SocketStatusContext.Provider>
    </SocketActionsContext.Provider>
  );
};

export const useSocketActions = () => {
  const ctx = useContext(SocketActionsContext);
  if (!ctx) throw new Error("useSocketActions must be used inside SocketProvider");
  return ctx;
};

export const useSocketStatus = () => {
  const ctx = useContext(SocketStatusContext);
  if (!ctx) throw new Error("useSocketStatus must be used inside SocketProvider");
  return ctx;
};

export const useChatTyping = (chatId: string) =>
  useContext(SocketTypingContext)[chatId] ?? EMPTY_STRING_ARRAY;

export const useChatReadMap = (chatId: string) =>
  useContext(SocketReadContext)[chatId] ?? EMPTY_READ_MAP;
