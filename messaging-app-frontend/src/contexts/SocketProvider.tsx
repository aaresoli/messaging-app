import { useQueryClient } from "../lib/query";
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
import { io, type Socket } from "../lib/socketClient";
import { useAuth } from "./AuthProvider";
import { apiFetch } from "../lib/api";
import {
  shouldEmitReadReceipt,
  shouldEmitStopTyping,
  shouldEmitTyping,
} from "../lib/messages";
import {
  WIRE_BINARY_VERSION,
  WIRE_EVENT,
  createWireClientSession,
  uuidToB64,
  type WireChatUpdatedTuple,
  type WireMessageNewTuple,
  type WirePresenceTuple,
  type WireReadTuple,
  type WireTypingTuple,
} from "../lib/socketWire";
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

const SEND_TIMEOUT_MS = 15_000;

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
  const currentUserId = user?.id;
  const queryClient = useQueryClient();
  const socketRef = useRef<Socket | null>(null);
  const typingTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );
  const lastTypingSentAtRef = useRef<Map<string, number>>(new Map());
  const lastReadStateRef = useRef<Map<string, { sentAt: number; lastMsgId?: string }>>(
    new Map(),
  );
  const joinedChatRef = useRef<string | null>(null);
  const joinedChatsOnSocketRef = useRef<Set<string>>(new Set());
  const wireSessionRef = useRef(createWireClientSession());

  const [statusState, setStatusState] = useState<SocketStatusState>({
    connected: false,
    status: "disconnected",
    lastError: null,
  });
  const [typingByChat, setTypingByChat] = useState<Record<string, string[]>>({});
  const [lastReadByChat, setLastReadByChat] = useState<
    Record<string, Record<string, string>>
  >({});

  const joinChatOnSocket = useCallback((sock: Socket, chatId: string) => {
    joinedChatsOnSocketRef.current.add(chatId);
    sock.emit(WIRE_EVENT.CHAT_JOIN, [uuidToB64(chatId)], (ack: unknown) => {
      wireSessionRef.current.applyJoinAck(chatId, ack);
    });
  }, []);

  useEffect(() => {
    if (!currentUserId) return;

    const typingTimers = typingTimersRef.current;
    const lastTypingSentAt = lastTypingSentAtRef.current;
    const lastReadState = lastReadStateRef.current;
    const joinedOnSocket = joinedChatsOnSocketRef.current;
    const wireSession = wireSessionRef.current;

    setStatusState({ connected: false, status: "connecting", lastError: null });

    const socket = io(SOCKET_URL, {
      withCredentials: true,
      transports: ["websocket", "polling"],
      auth: { w: WIRE_BINARY_VERSION },
      reconnection: true,
      reconnectionAttempts: Infinity,
    });
    socketRef.current = socket;

    socket.on("connect", () => {
      wireSession.reset();
      joinedOnSocket.clear();
      lastTypingSentAt.clear();
      lastReadState.clear();
      setStatusState({ connected: true, status: "connected", lastError: null });
      if (joinedChatRef.current) {
        joinChatOnSocket(socket, joinedChatRef.current);
      }
    });
    socket.on("disconnect", () => {
      joinedOnSocket.clear();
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
      if (message.senderId !== currentUserId) {
        lastReadState.delete(chatId);
      }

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
            incrementUnread && message.senderId !== currentUserId
              ? chat.unreadCount + 1
              : chat.unreadCount,
        })),
      );
    };

    socket.on(WIRE_EVENT.MESSAGE_NEW, (payload: WireMessageNewTuple) => {
      const message = wireSession.decodeMessageNew(payload);
      if (!message.chatId) return;
      applyIncomingMessage(message.chatId, message, false);
    });

    socket.on(WIRE_EVENT.CHAT_UPDATED, (payload: WireChatUpdatedTuple) => {
      const message = wireSession.decodeChatUpdated(payload);
      if (!message.chatId) return;
      applyIncomingMessage(message.chatId, message, true);
    });

    socket.on(WIRE_EVENT.PRESENCE_UPDATE, (payload: WirePresenceTuple) => {
      const { userId, isOnline, lastSeen } = wireSession.decodePresence(payload);
      if (!userId) return;
      queryClient.setQueryData<UsersMap>(["usersMap"], (old) => {
        if (!old?.[userId]) return old;
        const prev = old[userId];
        return {
          ...old,
          [userId]:
            lastSeen !== undefined
              ? { ...prev, isOnline, lastSeen }
              : { ...prev, isOnline },
        };
      });
    });

    socket.on(WIRE_EVENT.TYPING_START, (payload: WireTypingTuple) => {
      const { chatId, userId } = wireSession.decodeTyping(payload);
      if (!chatId || !userId || userId === currentUserId) return;
      const timerKey = `${chatId}:${userId}`;
      const existingTimer = typingTimers.get(timerKey);
      if (existingTimer) clearTimeout(existingTimer);

      setTypingByChat((current) => {
        const prevList = current[chatId] ?? EMPTY_STRING_ARRAY;
        if (prevList.includes(userId)) return current;
        return { ...current, [chatId]: [...prevList, userId] };
      });

      typingTimers.set(
        timerKey,
        setTimeout(() => {
          typingTimers.delete(timerKey);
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
    });

    socket.on(WIRE_EVENT.TYPING_STOP, (payload: WireTypingTuple) => {
      const { chatId, userId } = wireSession.decodeTyping(payload);
      if (!chatId || !userId) return;
      const timerKey = `${chatId}:${userId}`;
      const existingTimer = typingTimers.get(timerKey);
      if (existingTimer) clearTimeout(existingTimer);
      typingTimers.delete(timerKey);
      setTypingByChat((current) => {
        const prevList = current[chatId];
        if (!prevList?.includes(userId)) return current;
        return {
          ...current,
          [chatId]: prevList.filter((id) => id !== userId),
        };
      });
    });

    socket.on(WIRE_EVENT.MESSAGE_READ, (payload: WireReadTuple) => {
      const { chatId, userId, readAt } = wireSession.decodeRead(payload);
      if (!chatId || !userId) return;
      setLastReadByChat((current) => ({
        ...current,
        [chatId]: {
          ...(current[chatId] ?? {}),
          [userId]: readAt,
        },
      }));
    });

    socket.on(WIRE_EVENT.SYNC_NEEDED, () => {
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
      wireSession.reset();
      joinedOnSocket.clear();
      lastTypingSentAt.clear();
      lastReadState.clear();
      typingTimers.forEach(clearTimeout);
      typingTimers.clear();
      setTypingByChat({});
    };
  }, [currentUserId, joinChatOnSocket, queryClient]);

  const joinChat = useCallback(
    (chatId: string) => {
      joinedChatRef.current = chatId;
      const sock = socketRef.current;
      if (sock?.connected) {
        joinChatOnSocket(sock, chatId);
      }
    },
    [joinChatOnSocket],
  );

  const leaveChat = useCallback((chatId: string) => {
    if (joinedChatRef.current === chatId) {
      joinedChatRef.current = null;
    }
    const sock = socketRef.current;
    if (sock?.connected && joinedChatsOnSocketRef.current.has(chatId)) {
      joinedChatsOnSocketRef.current.delete(chatId);
      sock.emit(
        WIRE_EVENT.CHAT_LEAVE,
        wireSessionRef.current.encodeChatRef(chatId),
      );
    }
  }, []);

  const startTyping = useCallback((chatId: string) => {
    const sock = socketRef.current;
    if (!sock?.connected) return;
    const now = Date.now();
    const lastSentAt = lastTypingSentAtRef.current.get(chatId);
    if (!shouldEmitTyping(lastSentAt, now)) return;
    lastTypingSentAtRef.current.set(chatId, now);
    sock.emit(
      WIRE_EVENT.TYPING_START,
      wireSessionRef.current.encodeChatRef(chatId),
    );
  }, []);

  const stopTyping = useCallback((chatId: string) => {
    const lastSentAt = lastTypingSentAtRef.current.get(chatId);
    if (!shouldEmitStopTyping(lastSentAt)) return;
    lastTypingSentAtRef.current.delete(chatId);
    const sock = socketRef.current;
    if (sock?.connected) {
      sock.emit(
        WIRE_EVENT.TYPING_STOP,
        wireSessionRef.current.encodeChatRef(chatId),
      );
    }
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
          // No reply comes back once the connection drops. Failing here offers a retry, which
          // reuses the ID, so a message that did arrive is not stored twice.
          const settle = () => {
            clearTimeout(timer);
            sock.off("disconnect", onLost);
          };
          const onLost = () => {
            settle();
            reject(new Error("Connection lost before the message was confirmed"));
          };
          const timer = setTimeout(onLost, SEND_TIMEOUT_MS);
          sock.on("disconnect", onLost);
          sock.emit(
            WIRE_EVENT.MESSAGE_SEND,
            wireSessionRef.current.encodeSendMessage(
              chatId,
              content,
              clientMessageId,
            ),
            (ack: unknown) => {
              settle();
              const decoded = wireSessionRef.current.decodeSendAck(ack);
              if (decoded.ok) {
                resolve({
                  id: decoded.id,
                  createdAt: decoded.createdAt,
                  status: decoded.status,
                });
              } else {
                reject(new Error(decoded.message));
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
      const chats = queryClient.getQueryData<Chat[]>(["chats"]);
      const chat = chats?.find((c) => c.id === chatId);
      const lastMsgId = chat?.lastMessage?.id;
      const now = Date.now();
      const prev = lastReadStateRef.current.get(chatId);

      if (!shouldEmitReadReceipt(prev, chat?.unreadCount, lastMsgId, now)) {
        return;
      }

      const clearUnread = () => {
        queryClient.setQueryData<Chat[]>(["chats"], (old) =>
          old?.map((c) =>
            c.id === chatId && c.unreadCount > 0 ? { ...c, unreadCount: 0 } : c,
          ),
        );
      };

      lastReadStateRef.current.set(chatId, { sentAt: now, lastMsgId });

      const sock = socketRef.current;
      if (sock?.connected) {
        clearUnread();
        sock.emit(
          WIRE_EVENT.MESSAGE_READ,
          wireSessionRef.current.encodeChatRef(chatId),
        );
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
