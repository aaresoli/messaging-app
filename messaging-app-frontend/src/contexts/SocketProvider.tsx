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
import { shouldEmitTyping } from "../lib/messages";
import type { Chat, Message } from "../types";

type MessagesInfiniteData = {
  pages: { messages: Message[]; nextCursor: string | null }[];
  pageParams: unknown[];
};

type SocketContextValue = {
  connected: boolean;
  status: "connecting" | "connected" | "disconnected" | "error";
  lastError: string | null;
  typingByChat: Record<string, string[]>;
  lastReadByChat: Record<string, Record<string, string>>;
  joinChat: (chatId: string) => void;
  leaveChat: (chatId: string) => void;
  startTyping: (chatId: string) => void;
  stopTyping: (chatId: string) => void;
};

const SocketContext = createContext<SocketContextValue | null>(null);
const SOCKET_URL =
  import.meta.env.VITE_SOCKET_URL ??
  import.meta.env.VITE_API_URL ??
  "http://localhost:3000";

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

export const SocketProvider = ({ children }: { children: ReactNode }) => {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const socketRef = useRef<Socket | null>(null);
  const typingTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );
  const lastTypingSentAtRef = useRef<Map<string, number>>(new Map());
  const [connected, setConnected] = useState(false);
  const [status, setStatus] =
    useState<SocketContextValue["status"]>("disconnected");
  const [lastError, setLastError] = useState<string | null>(null);
  const [typingByChat, setTypingByChat] = useState<Record<string, string[]>>(
    {},
  );
  const [lastReadByChat, setLastReadByChat] = useState<
    Record<string, Record<string, string>>
  >({});

  useEffect(() => {
    if (!user) return;

    const typingTimers = typingTimersRef.current;
    setStatus("connecting");
    setLastError(null);
    const socket = io(SOCKET_URL, {
      withCredentials: true,
      transports: ["websocket", "polling"],
      reconnection: true,
      reconnectionAttempts: Infinity,
    });
    socketRef.current = socket;
    socket.on("connect", () => {
      setConnected(true);
      setStatus("connected");
      setLastError(null);
    });
    socket.on("disconnect", () => {
      setConnected(false);
      setStatus("disconnected");
    });
    socket.on("connect_error", (error) => {
      setConnected(false);
      setStatus("error");
      setLastError(error.message);
    });
    socket.io.on("reconnect_attempt", () => {
      setStatus("connecting");
    });

    socket.on("message:new", (message: Message) => {
      queryClient.setQueryData<MessagesInfiniteData>(
        ["messages", message.chatId],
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
        old
          ?.map((chat) =>
            chat.id === message.chatId
              ? {
                  ...chat,
                  lastMessage: message,
                  lastMessageAt: message.createdAt,
                }
              : chat,
          )
          .sort(
            (a, b) => +new Date(b.lastMessageAt) - +new Date(a.lastMessageAt),
          ),
      );
    });

    socket.on(
      "chat:updated",
      ({ chatId, lastMessage }: { chatId: string; lastMessage: Message }) => {
        queryClient.setQueryData<Chat[]>(["chats"], (old) =>
          old
            ?.map((chat) =>
              chat.id === chatId
                ? {
                    ...chat,
                    lastMessage,
                    lastMessageAt: lastMessage.createdAt,
                    unreadCount:
                      lastMessage.senderId === user.id
                        ? chat.unreadCount
                        : Math.max(chat.unreadCount, 1),
                  }
                : chat,
            )
            .sort(
              (a, b) => +new Date(b.lastMessageAt) - +new Date(a.lastMessageAt),
            ),
        );
      },
    );

    socket.on("presence:update", ({ userId, isOnline, lastSeen }) => {
      queryClient.setQueryData<Chat[]>(["chats"], (old) =>
        old?.map((chat) => ({
          ...chat,
          members: chat.members.map((member) =>
            member.user.id === userId
              ? { ...member, user: { ...member.user, isOnline, lastSeen } }
              : member,
          ),
        })),
      );
    });

    socket.on(
      "typing:start",
      ({ chatId, userId }: { chatId: string; userId: string }) => {
        if (userId === user.id) return;
        const timerKey = `${chatId}:${userId}`;
        const existingTimer = typingTimersRef.current.get(timerKey);
        if (existingTimer) clearTimeout(existingTimer);

        setTypingByChat((current) => {
          const chatTypers = new Set(current[chatId] ?? []);
          chatTypers.add(userId);
          return { ...current, [chatId]: Array.from(chatTypers) };
        });

        typingTimersRef.current.set(
          timerKey,
          setTimeout(() => {
            typingTimersRef.current.delete(timerKey);
            setTypingByChat((current) => ({
              ...current,
              [chatId]: (current[chatId] ?? []).filter((id) => id !== userId),
            }));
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
        setTypingByChat((current) => ({
          ...current,
          [chatId]: (current[chatId] ?? []).filter((id) => id !== userId),
        }));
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
      setConnected(false);
      setStatus("disconnected");
      socket.disconnect();
      socketRef.current = null;
      typingTimers.forEach(clearTimeout);
      typingTimers.clear();
      setTypingByChat({});
    };
  }, [queryClient, user]);

  const joinChat = useCallback((chatId: string) => {
    socketRef.current?.emit("chat:join", { chatId });
  }, []);

  const leaveChat = useCallback((chatId: string) => {
    socketRef.current?.emit("chat:leave", { chatId });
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

  const value = useMemo(
    () => ({
      connected,
      status,
      lastError,
      typingByChat,
      lastReadByChat,
      joinChat,
      leaveChat,
      startTyping,
      stopTyping,
    }),
    [
      connected,
      joinChat,
      lastError,
      lastReadByChat,
      leaveChat,
      startTyping,
      status,
      stopTyping,
      typingByChat,
    ],
  );

  return (
    <SocketContext.Provider value={value}>{children}</SocketContext.Provider>
  );
};

export const useSocket = () => {
  const context = useContext(SocketContext);
  if (!context) throw new Error("useSocket must be used inside SocketProvider");
  return context;
};
