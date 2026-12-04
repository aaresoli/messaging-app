import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { clsx } from "clsx";
import {
  ArrowLeft,
  Image as ImageIcon,
  LogOut,
  MessageCircle,
  Plus,
  Search,
  SendHorizontal,
  Settings,
  Users,
  X,
} from "lucide-react";
import {
  FormEvent,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Avatar, GroupAvatar } from "../components/Avatar";
import GroupDialog from "../components/GroupDialog";
import ProfilePanel from "../components/ProfilePanel";
import { useAuth } from "../contexts/AuthProvider";
import {
  SocketProvider,
  moveChatToTopOrUpdate,
  useChatReadMap,
  useChatTyping,
  useSocketActions,
  useSocketStatus,
} from "../contexts/SocketProvider";
import { apiFetch } from "../lib/api";
import {
  createOptimisticMessage,
  getMessageStatusLabel,
} from "../lib/messages";
import { formatRelative, formatTime, fullName } from "../lib/time";
import type {
  Chat,
  ChatsResponse,
  Message,
  MessagesPage,
  SenderSummary,
  User,
  UsersMap,
} from "../types";

type MessagesInfiniteData = {
  pages: MessagesPage[];
  pageParams: unknown[];
};

const EMPTY_CHATS: Chat[] = [];
const EMPTY_USERS_MAP: UsersMap = {};
const EMPTY_USERS_LIST: User[] = [];

const previewText = (message: Message | null) => {
  if (!message) return "No messages yet";
  if (message.type === "IMAGE") return "Sent an image";
  return message.content;
};

const sortChats = (chats: Chat[]) =>
  [...chats].sort((a, b) =>
    b.lastMessageAt > a.lastMessageAt
      ? 1
      : b.lastMessageAt < a.lastMessageAt
        ? -1
        : 0,
  );

const resolveOtherMembers = (
  chat: Chat,
  userId: string,
  usersMap: UsersMap,
): User[] => {
  const result: User[] = [];
  for (const id of chat.memberIds) {
    if (id !== userId) {
      const u = usersMap[id];
      if (u) result.push(u);
    }
  }
  return result;
};

export default function Workspace() {
  return (
    <SocketProvider>
      <WorkspaceInner />
    </SocketProvider>
  );
}

function WorkspaceInner() {
  const { user, logout, refreshUser } = useAuth();
  const { joinChat, leaveChat, markChatRead } = useSocketActions();
  const queryClient = useQueryClient();
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [panel, setPanel] = useState<"chats" | "users" | "profile">("chats");
  const [search, setSearch] = useState("");
  const [groupOpen, setGroupOpen] = useState(false);
  const [mobileChatOpen, setMobileChatOpen] = useState(false);
  const [peopleError, setPeopleError] = useState<string | null>(null);

  const chatsQuery = useQuery({
    queryKey: ["chats"],
    queryFn: async () => {
      const res = await apiFetch<ChatsResponse>("/api/chats");
      queryClient.setQueryData<UsersMap>(["usersMap"], (old) => ({
        ...(old ?? {}),
        ...res.users,
      }));
      return sortChats(res.chats);
    },
  });

  const usersMapQuery = useQuery<UsersMap>({
    queryKey: ["usersMap"],
    queryFn: () => EMPTY_USERS_MAP,
    enabled: false,
  });

  const usersQuery = useQuery({
    queryKey: ["users"],
    enabled: panel === "users" || groupOpen,
    queryFn: async () => {
      const list = (await apiFetch<{ users: User[] }>("/api/users")).users;
      queryClient.setQueryData<UsersMap>(["usersMap"], (old) => {
        const next = { ...(old ?? {}) };
        for (const u of list) next[u.id] = { ...(next[u.id] ?? {}), ...u };
        return next;
      });
      return list;
    },
  });

  const chats = chatsQuery.data ?? EMPTY_CHATS;
  const usersMap = usersMapQuery.data ?? EMPTY_USERS_MAP;

  const effectiveChatId = activeChatId ?? chats[0]?.id ?? null;

  const activeChat = useMemo(
    () => chats.find((chat) => chat.id === effectiveChatId) ?? null,
    [chats, effectiveChatId],
  );

  useEffect(() => {
    if (!effectiveChatId) return;
    joinChat(effectiveChatId);
    return () => leaveChat(effectiveChatId);
  }, [effectiveChatId, joinChat, leaveChat]);

  const activeUnread = activeChat?.unreadCount ?? 0;
  useEffect(() => {
    if (!effectiveChatId || activeUnread <= 0) return;
    markChatRead(effectiveChatId);
  }, [activeUnread, effectiveChatId, markChatRead]);

  const handleSelectChat = useCallback((chatId: string) => {
    setActiveChatId(chatId);
    setMobileChatOpen(true);
  }, []);

  const handlePrefetchChat = useCallback(
    (chatId: string) => {
      void queryClient.prefetchInfiniteQuery({
        queryKey: ["messages", chatId],
        initialPageParam: null as string | null,
        queryFn: async () => {
          const page = await apiFetch<MessagesPage>(
            `/api/chats/${chatId}/messages?limit=30`,
          );
          if (page.senders) {
            queryClient.setQueryData<UsersMap>(["usersMap"], (old) => ({
              ...(old ?? {}),
              ...page.senders,
            }));
          }
          return page;
        },
        staleTime: 20_000,
      });
    },
    [queryClient],
  );

  const handleMessageSent = useCallback(
    (message: Message) => {
      if (!message.chatId) return;
      const targetChatId = message.chatId;
      queryClient.setQueryData<Chat[]>(["chats"], (old) =>
        moveChatToTopOrUpdate(old, targetChatId, (chat) => ({
          ...chat,
          lastMessage: message,
          lastMessageAt: message.createdAt,
        })),
      );
    },
    [queryClient],
  );

  const normalizedSearch = search.trim().toLowerCase();
  const filteredChats = useMemo(() => {
    if (!normalizedSearch) return chats;
    return chats.filter((chat) =>
      chat.name.toLowerCase().includes(normalizedSearch),
    );
  }, [chats, normalizedSearch]);

  const usersList = usersQuery.data ?? EMPTY_USERS_LIST;
  const filteredUsers = useMemo(() => {
    if (!normalizedSearch) return usersList;
    return usersList.filter((item) =>
      fullName(item).toLowerCase().includes(normalizedSearch),
    );
  }, [normalizedSearch, usersList]);

  if (!user) return null;

  const startDirectChat = async (otherUserId: string) => {
    setPeopleError(null);
    try {
      const result = await apiFetch<{ chat: Chat; users: UsersMap }>(
        "/api/chats/direct",
        {
          method: "POST",
          body: { otherUserId },
        },
      );
      queryClient.setQueryData<UsersMap>(["usersMap"], (old) => ({
        ...(old ?? {}),
        ...result.users,
      }));
      queryClient.setQueryData<Chat[]>(["chats"], (old) => {
        const existing = old ?? EMPTY_CHATS;
        const without = existing.filter((c) => c.id !== result.chat.id);
        return [result.chat, ...without];
      });
      setActiveChatId(result.chat.id);
      setPanel("chats");
      setMobileChatOpen(true);
    } catch (error) {
      setPeopleError(
        error instanceof Error ? error.message : "Unable to start chat",
      );
    }
  };

  return (
    <main className="h-screen overflow-hidden bg-paper p-0 text-ink md:p-4">
      <div className="mx-auto flex h-full max-w-7xl overflow-hidden border-line bg-panel shadow-[0_30px_90px_rgba(21,23,26,.12)] md:rounded-lg md:border">
        <nav className="hidden w-[72px] shrink-0 flex-col items-center border-r border-line bg-ink py-4 text-panel md:flex">
          <button className="mb-8 grid h-11 w-11 place-items-center rounded-full bg-panel text-ink">
            <MessageCircle size={21} />
          </button>
          <RailButton
            active={panel === "chats"}
            icon={<MessageCircle size={20} />}
            onClick={() => setPanel("chats")}
          />
          <RailButton
            active={panel === "users"}
            icon={<Users size={20} />}
            onClick={() => setPanel("users")}
          />
          <RailButton
            active={panel === "profile"}
            icon={<Settings size={20} />}
            onClick={() => setPanel("profile")}
          />
          <button
            onClick={() => void logout()}
            className="mt-auto grid h-10 w-10 place-items-center rounded-md text-panel/70 transition hover:bg-panel/10 hover:text-panel"
            title="Log out"
          >
            <LogOut size={20} />
          </button>
        </nav>

        <aside
          className={clsx(
            "h-full w-full shrink-0 border-r border-line bg-panel md:w-[22rem]",
            mobileChatOpen && "hidden md:block",
          )}
        >
          <div className="flex h-[68px] items-center justify-between border-b border-line px-4">
            <div>
              <h1 className="font-serif text-3xl leading-none">
                {panel === "profile"
                  ? "Profile"
                  : panel === "users"
                    ? "People"
                    : "Inbox"}
              </h1>
              <p className="mt-1 text-xs text-muted">{fullName(user)}</p>
            </div>
            {panel === "chats" && (
              <button
                onClick={() => setGroupOpen(true)}
                className="grid h-10 w-10 place-items-center rounded-md bg-fern text-white transition hover:bg-skyline"
                title="Create group"
              >
                <Plus size={20} />
              </button>
            )}
          </div>

          {panel !== "profile" && (
            <div className="border-b border-line p-3">
              <label className="flex h-11 items-center gap-2 rounded-md bg-paper px-3 text-muted">
                <Search size={18} />
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  className="w-full bg-transparent text-sm outline-none"
                  placeholder={
                    panel === "users" ? "Search people" : "Search chats"
                  }
                />
              </label>
            </div>
          )}

          <div className="scrollbar-soft h-[calc(100%-8.5rem)] overflow-y-auto pb-16 md:pb-0">
            {panel === "users" && peopleError && (
              <p className="border-b border-coral/30 bg-coral/10 px-4 py-2 text-sm text-coral">
                {peopleError}
              </p>
            )}
            {panel === "users" && usersQuery.isError && (
              <p className="px-4 py-6 text-sm text-coral">
                Could not load people. Refresh the page.
              </p>
            )}
            {panel === "users" && usersQuery.isLoading && (
              <p className="px-4 py-6 text-sm text-muted">Loading people…</p>
            )}
            {panel === "chats" &&
              filteredChats.map((chat) => (
                <ChatRow
                  key={chat.id}
                  chat={chat}
                  currentUserId={user.id}
                  usersMap={usersMap}
                  active={chat.id === effectiveChatId}
                  onSelect={handleSelectChat}
                  onPrefetch={handlePrefetchChat}
                />
              ))}

            {panel === "users" &&
              filteredUsers.map((item) => (
                <button
                  key={item.id}
                  onClick={() => void startDirectChat(item.id)}
                  className="flex w-full items-center gap-3 border-b border-line/70 px-4 py-3 text-left transition hover:bg-paper"
                >
                  <Avatar user={item} />
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">
                      {fullName(item)}
                    </span>
                    <span className="block truncate text-sm text-muted">
                      {item.about || "Available"}
                    </span>
                  </span>
                </button>
              ))}

            {panel === "profile" && (
              <ProfilePanel user={user} refreshUser={refreshUser} />
            )}
          </div>
        </aside>

        <section
          className={clsx(
            "h-full min-w-0 flex-1",
            !mobileChatOpen && "hidden md:block",
          )}
        >
          {activeChat ? (
            <ChatPane
              key={activeChat.id}
              chat={activeChat}
              currentUser={user}
              usersMap={usersMap}
              onBack={() => setMobileChatOpen(false)}
              onMessageSent={handleMessageSent}
            />
          ) : (
            <div className="grid h-full place-items-center bg-paper">
              <div className="text-center">
                <MessageCircle className="mx-auto mb-4 text-muted" size={44} />
                <p className="font-serif text-4xl">Select a conversation</p>
              </div>
            </div>
          )}
        </section>
      </div>

      {groupOpen && (
        <GroupDialog
          users={usersList}
          onClose={() => setGroupOpen(false)}
          onCreated={(result) => {
            queryClient.setQueryData<UsersMap>(["usersMap"], (old) => ({
              ...(old ?? {}),
              ...result.users,
            }));
            queryClient.setQueryData<Chat[]>(["chats"], (old) => [
              result.chat,
              ...(old ?? EMPTY_CHATS),
            ]);
            setActiveChatId(result.chat.id);
            setMobileChatOpen(true);
            setGroupOpen(false);
          }}
        />
      )}

      <nav className="fixed bottom-0 left-0 right-0 grid h-16 grid-cols-4 border-t border-line bg-panel md:hidden">
        <MobileNav
          active={panel === "chats"}
          onClick={() => {
            setPanel("chats");
            setMobileChatOpen(false);
          }}
          icon={<MessageCircle />}
        />
        <MobileNav
          active={panel === "users"}
          onClick={() => {
            setPanel("users");
            setMobileChatOpen(false);
          }}
          icon={<Users />}
        />
        <MobileNav
          active={panel === "profile"}
          onClick={() => {
            setPanel("profile");
            setMobileChatOpen(false);
          }}
          icon={<Settings />}
        />
        <MobileNav onClick={() => void logout()} icon={<LogOut />} />
      </nav>
    </main>
  );
}

function RailButton({
  active,
  icon,
  onClick,
}: {
  active: boolean;
  icon: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={clsx(
        "mb-3 grid h-10 w-10 place-items-center rounded-md transition",
        active
          ? "bg-panel text-ink"
          : "text-panel/65 hover:bg-panel/10 hover:text-panel",
      )}
    >
      {icon}
    </button>
  );
}

function MobileNav({
  active,
  icon,
  onClick,
}: {
  active?: boolean;
  icon: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={clsx(
        "grid place-items-center",
        active ? "text-fern" : "text-muted",
      )}
    >
      {icon}
    </button>
  );
}

const ChatRow = memo(function ChatRow({
  chat,
  currentUserId,
  usersMap,
  active,
  onSelect,
  onPrefetch,
}: {
  chat: Chat;
  currentUserId: string;
  usersMap: UsersMap;
  active: boolean;
  onSelect: (chatId: string) => void;
  onPrefetch: (chatId: string) => void;
}) {
  const others = useMemo(
    () => resolveOtherMembers(chat, currentUserId, usersMap),
    [chat, currentUserId, usersMap],
  );
  return (
    <button
      onClick={() => onSelect(chat.id)}
      onMouseEnter={() => onPrefetch(chat.id)}
      onFocus={() => onPrefetch(chat.id)}
      className={clsx(
        "flex w-full items-center gap-3 border-b border-line/70 px-4 py-3 text-left transition hover:bg-paper",
        active && "bg-fern-soft",
      )}
    >
      {chat.isGroup ? (
        <GroupAvatar users={others} />
      ) : (
        <Avatar user={others[0]} />
      )}
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-3">
          <span className="truncate font-semibold">{chat.name}</span>
          <span className="shrink-0 text-xs text-muted">
            {formatRelative(chat.lastMessageAt)}
          </span>
        </span>
        <span className="mt-1 block truncate text-sm text-muted">
          {previewText(chat.lastMessage)}
        </span>
      </span>
      {chat.unreadCount > 0 && (
        <span className="grid h-6 min-w-6 place-items-center rounded-full bg-coral px-2 text-xs font-bold text-white">
          {chat.unreadCount}
        </span>
      )}
    </button>
  );
});

const MessageBubble = memo(function MessageBubble({
  message,
  sender,
  mine,
  readAt,
}: {
  message: Message;
  sender: SenderSummary | undefined;
  mine: boolean;
  readAt: string | undefined;
}) {
  const statusLabel = getMessageStatusLabel(message, readAt);
  return (
    <>
      {!mine && <Avatar user={sender} size="sm" />}
      <div
        className={clsx(
          "max-w-[82%] rounded-lg px-3 py-2 shadow-sm md:max-w-[62%]",
          mine
            ? "bg-fern text-white"
            : "border border-line bg-panel text-ink",
        )}
      >
        {message.type === "IMAGE" ? (
          <img
            src={message.media?.url ?? message.content}
            alt="Message attachment"
            loading="lazy"
            decoding="async"
            className="max-h-80 rounded-md object-cover"
          />
        ) : (
          <p className="whitespace-pre-wrap break-words text-sm leading-6">
            {message.content}
          </p>
        )}
        <span
          className={clsx(
            "mt-1 block text-right text-[11px]",
            mine ? "text-white/70" : "text-muted",
          )}
        >
          {formatTime(message.createdAt)} {statusLabel}
        </span>
      </div>
    </>
  );
});

function ChatHeader({
  chat,
  currentUserId,
  usersMap,
  onBack,
}: {
  chat: Chat;
  currentUserId: string;
  usersMap: UsersMap;
  onBack: () => void;
}) {
  const { status } = useSocketStatus();
  const typingIds = useChatTyping(chat.id);
  const others = useMemo(
    () => resolveOtherMembers(chat, currentUserId, usersMap),
    [chat, currentUserId, usersMap],
  );

  const typingLabel = useMemo(() => {
    if (typingIds.length === 0) return null;
    if (typingIds.length === 1) {
      const typer = usersMap[typingIds[0]];
      return typer ? `${fullName(typer)} is typing` : "Typing";
    }
    return `${typingIds.length} people are typing`;
  }, [typingIds, usersMap]);

  const connectionLabel =
    status === "connected"
      ? "Live"
      : status === "connecting"
        ? "Connecting"
        : status === "error"
          ? "Connection issue"
          : "Offline";
  const connectionClass =
    status === "connected"
      ? "bg-fern"
      : status === "connecting"
        ? "bg-coral"
        : "bg-muted";

  return (
    <header className="flex h-[68px] shrink-0 items-center gap-3 border-b border-line bg-panel px-4">
      <button
        onClick={onBack}
        className="grid h-10 w-10 place-items-center rounded-md md:hidden"
      >
        <ArrowLeft size={20} />
      </button>
      {chat.isGroup ? (
        <GroupAvatar users={others} />
      ) : (
        <Avatar user={others[0]} />
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold">{chat.name}</p>
        <p className="truncate text-sm text-muted">
          {typingLabel ??
            (chat.isGroup
              ? `${chat.memberIds.length} members`
              : others[0]?.isOnline
                ? "Online"
                : `Last seen ${formatRelative(others[0]?.lastSeen)}`)}
        </p>
      </div>
      <div className="hidden items-center gap-2 rounded-full border border-line bg-paper px-3 py-1 text-xs text-muted sm:flex">
        <span className={clsx("h-2 w-2 rounded-full", connectionClass)} />
        {connectionLabel}
      </div>
    </header>
  );
}

type PendingPayload =
  | { kind: "TEXT"; clientMessageId: string; content: string }
  | { kind: "IMAGE"; clientMessageId: string; formData: FormData };

function MessageComposer({
  chatId,
  currentUser,
  onMessageSent,
}: {
  chatId: string;
  currentUser: User;
  onMessageSent: (message: Message) => void;
}) {
  const queryClient = useQueryClient();
  const { startTyping, stopTyping, sendTextMessage } = useSocketActions();
  const [draft, setDraft] = useState("");
  const [image, setImage] = useState<File | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [failedSend, setFailedSend] = useState<PendingPayload | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const objectUrlsRef = useRef<Map<string, string>>(new Map());

  const revokeObjectUrl = useCallback(
    (clientMessageId: string | null | undefined) => {
      if (!clientMessageId) return;
      const objectUrl = objectUrlsRef.current.get(clientMessageId);
      if (!objectUrl) return;
      URL.revokeObjectURL(objectUrl);
      objectUrlsRef.current.delete(clientMessageId);
    },
    [],
  );

  useEffect(
    () => () => {
      objectUrlsRef.current.forEach((objectUrl) =>
        URL.revokeObjectURL(objectUrl),
      );
      objectUrlsRef.current.clear();
    },
    [],
  );

  useEffect(() => {
    setSendError(null);
    setFailedSend(null);
    objectUrlsRef.current.forEach((objectUrl) =>
      URL.revokeObjectURL(objectUrl),
    );
    objectUrlsRef.current.clear();
  }, [chatId]);

  const sendMutation = useMutation({
    mutationFn: async (payload: PendingPayload): Promise<Message> => {
      if (payload.kind === "TEXT") {
        const ack = await sendTextMessage({
          chatId,
          content: payload.content,
          clientMessageId: payload.clientMessageId,
        });
        return {
          id: ack.id,
          chatId,
          senderId: currentUser.id,
          content: payload.content,
          type: "TEXT",
          status: ack.status,
          clientMessageId: payload.clientMessageId,
          createdAt: ack.createdAt,
        };
      }
      return (
        await apiFetch<{ message: Message }>(`/api/chats/${chatId}/messages`, {
          method: "POST",
          body: payload.formData,
        })
      ).message;
    },
    onSuccess: (message, payload) => {
      const clientMessageId = payload.clientMessageId;
      setSendError(null);
      setFailedSend((current) =>
        current?.clientMessageId === clientMessageId ? null : current,
      );
      revokeObjectUrl(clientMessageId);
      queryClient.setQueryData<MessagesInfiniteData>(
        ["messages", chatId],
        (old) => {
          if (!old) return old;
          const pages = [...old.pages];
          const lastPage = pages[pages.length - 1] ?? {
            messages: [],
            nextCursor: null,
          };
          const msgs = lastPage.messages;
          const idx = msgs.findIndex(
            (item) =>
              item.id === message.id ||
              (clientMessageId && item.clientMessageId === clientMessageId),
          );
          const nextMsgs =
            idx === -1
              ? [...msgs, message]
              : msgs.map((item, i) => (i === idx ? message : item));
          pages[pages.length - 1] = { ...lastPage, messages: nextMsgs };
          return { ...old, pages };
        },
      );
      onMessageSent({ ...message, chatId });
    },
    onError: (error, payload) => {
      const clientMessageId = payload.clientMessageId;
      setSendError(error instanceof Error ? error.message : "Message failed");
      setFailedSend(payload);
      queryClient.setQueryData<MessagesInfiniteData>(
        ["messages", chatId],
        (old) => {
          if (!old) return old;
          return {
            ...old,
            pages: old.pages.map((page) => ({
              ...page,
              messages: page.messages.map((message) =>
                message.clientMessageId === clientMessageId
                  ? { ...message, status: "FAILED" }
                  : message,
              ),
            })),
          };
        },
      );
    },
  });

  const retryFailedSend = () => {
    if (!failedSend || sendMutation.isPending) return;
    setSendError(null);
    const failedId = failedSend.clientMessageId;
    queryClient.setQueryData<MessagesInfiniteData>(
      ["messages", chatId],
      (old) => {
        if (!old) return old;
        return {
          ...old,
          pages: old.pages.map((page) => ({
            ...page,
            messages: page.messages.map((message) =>
              message.clientMessageId === failedId
                ? { ...message, status: "SENDING" }
                : message,
            ),
          })),
        };
      },
    );
    sendMutation.mutate(failedSend);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = draft.trim();
    if ((!trimmed && !image) || sendMutation.isPending) return;

    const clientMessageId = crypto.randomUUID();
    const imageUrl = image ? URL.createObjectURL(image) : null;
    if (imageUrl) objectUrlsRef.current.set(clientMessageId, imageUrl);
    const optimistic = createOptimisticMessage({
      chatId,
      currentUser,
      clientMessageId,
      draft: trimmed,
      image,
      imageUrl,
    });

    queryClient.setQueryData<MessagesInfiniteData>(
      ["messages", chatId],
      (old) => {
        if (!old)
          return {
            pages: [{ messages: [optimistic], nextCursor: null }],
            pageParams: [null],
          };
        const pages = [...old.pages];
        const lastPage = pages[pages.length - 1] ?? {
          messages: [],
          nextCursor: null,
        };
        pages[pages.length - 1] = {
          ...lastPage,
          messages: [...lastPage.messages, optimistic],
        };
        return { ...old, pages };
      },
    );

    let payload: PendingPayload;
    if (image) {
      const formData = new FormData();
      formData.append("clientMessageId", clientMessageId);
      formData.append("type", "IMAGE");
      formData.append("image", image);
      payload = { kind: "IMAGE", clientMessageId, formData };
    } else {
      payload = { kind: "TEXT", clientMessageId, content: trimmed };
    }

    setDraft("");
    setImage(null);
    if (fileRef.current) fileRef.current.value = "";
    sendMutation.mutate(payload);
    stopTyping(chatId);
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="border-t border-line bg-panel p-3"
    >
      {sendError && (
        <div className="mb-2 flex items-center justify-between gap-3 rounded-md border border-coral/30 bg-coral/10 px-3 py-2 text-sm text-coral">
          <span>{sendError}</span>
          {failedSend && (
            <button
              type="button"
              onClick={retryFailedSend}
              disabled={sendMutation.isPending}
              className="shrink-0 rounded-md bg-panel px-3 py-1 font-semibold text-ink disabled:opacity-60"
            >
              Retry
            </button>
          )}
        </div>
      )}
      {image && (
        <div className="mb-2 flex items-center justify-between rounded-md bg-paper px-3 py-2 text-sm">
          <span className="truncate">{image.name}</span>
          <button
            type="button"
            onClick={() => setImage(null)}
            className="text-muted"
          >
            <X size={16} />
          </button>
        </div>
      )}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="grid h-11 w-11 place-items-center rounded-md border border-line bg-paper text-muted transition hover:text-fern"
        >
          <ImageIcon size={20} />
        </button>
        <input
          ref={fileRef}
          hidden
          type="file"
          accept="image/*"
          onChange={(event) => setImage(event.target.files?.[0] ?? null)}
        />
        <input
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            startTyping(chatId);
          }}
          onBlur={() => stopTyping(chatId)}
          disabled={!!image}
          className="h-11 min-w-0 flex-1 rounded-md border border-line bg-paper px-4 outline-none transition focus:border-fern"
          placeholder={image ? "Ready to send image" : "Type a message"}
        />
        <button
          type="submit"
          disabled={sendMutation.isPending || (!draft.trim() && !image)}
          className="grid h-11 w-11 place-items-center rounded-md bg-ink text-panel transition hover:bg-skyline disabled:opacity-50"
        >
          <SendHorizontal size={20} />
        </button>
      </div>
    </form>
  );
}

function ChatPane({
  chat,
  currentUser,
  usersMap,
  onBack,
  onMessageSent,
}: {
  chat: Chat;
  currentUser: User;
  usersMap: UsersMap;
  onBack: () => void;
  onMessageSent: (message: Message) => void;
}) {
  const queryClient = useQueryClient();
  const { markChatRead } = useSocketActions();
  const readMap = useChatReadMap(chat.id);
  const scrollRef = useRef<HTMLDivElement>(null);
  const olderScrollSnapshotRef = useRef<{ height: number; top: number } | null>(
    null,
  );
  const currentChatRef = useRef<string | null>(null);

  const messagesQuery = useInfiniteQuery({
    queryKey: ["messages", chat.id],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const cursor = pageParam
        ? `&cursor=${encodeURIComponent(pageParam)}`
        : "";
      const page = await apiFetch<MessagesPage>(
        `/api/chats/${chat.id}/messages?limit=30${cursor}`,
      );
      if (page.senders) {
        queryClient.setQueryData<UsersMap>(["usersMap"], (old) => ({
          ...(old ?? {}),
          ...page.senders,
        }));
      }
      return page;
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });

  const messages = useMemo(
    () => messagesQuery.data?.pages.flatMap((page) => page.messages) ?? [],
    [messagesQuery.data],
  );

  const lastMessage = messages[messages.length - 1];
  const hasInitializedMessagesRef = useRef(messages.length > 0);
  const lastMarkedMsgRef = useRef<string | null>(lastMessage?.id ?? null);

  useEffect(() => {
    if (!lastMessage) return;
    if (!hasInitializedMessagesRef.current) {
      hasInitializedMessagesRef.current = true;
      lastMarkedMsgRef.current = lastMessage.id;
      return;
    }
    if (
      lastMessage.senderId !== currentUser.id &&
      lastMarkedMsgRef.current !== lastMessage.id
    ) {
      lastMarkedMsgRef.current = lastMessage.id;
      markChatRead(chat.id);
    }
  }, [chat.id, currentUser.id, lastMessage, markChatRead]);

  const latestOtherRead = useMemo(() => {
    let bestIso: string | undefined;
    let bestMs = 0;
    for (const [uid, iso] of Object.entries(readMap)) {
      if (uid === currentUser.id) continue;
      const ms = Date.parse(iso);
      if (!Number.isNaN(ms) && ms > bestMs) {
        bestMs = ms;
        bestIso = iso;
      }
    }
    return { iso: bestIso, ms: bestMs };
  }, [currentUser.id, readMap]);

  const getScrollElement = useCallback(() => scrollRef.current, []);
  const estimateSize = useCallback(() => 78, []);
  const getItemKey = useCallback(
    (index: number) =>
      messages[index]?.clientMessageId || messages[index]?.id || index,
    [messages],
  );

  const initialOffsetRef = useRef(messages.length * 78);

  const virtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement,
    estimateSize,
    getItemKey,
    initialOffset: initialOffsetRef.current,
    overscan: 4,
  });

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll || messages.length === 0) return;

    if (olderScrollSnapshotRef.current) {
      const snapshot = olderScrollSnapshotRef.current;
      olderScrollSnapshotRef.current = null;
      scroll.scrollTop = scroll.scrollHeight - snapshot.height + snapshot.top;
      return;
    }

    if (currentChatRef.current !== chat.id) {
      currentChatRef.current = chat.id;
      scroll.scrollTop = scroll.scrollHeight;
      return;
    }

    const distanceFromBottom =
      scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
    if (distanceFromBottom <= 240) {
      scroll.scrollTop = scroll.scrollHeight;
    }
  }, [chat.id, messages.length]);

  const rows = virtualizer.getVirtualItems();
  const loadOlderMessages = async () => {
    const scroll = scrollRef.current;
    if (scroll) {
      olderScrollSnapshotRef.current = {
        height: scroll.scrollHeight,
        top: scroll.scrollTop,
      };
    }
    await messagesQuery.fetchNextPage();
  };

  return (
    <div className="flex h-full flex-col bg-paper">
      <ChatHeader
        chat={chat}
        currentUserId={currentUser.id}
        usersMap={usersMap}
        onBack={onBack}
      />

      <div
        ref={scrollRef}
        className="scrollbar-soft min-h-0 flex-1 overflow-y-auto px-4 py-5"
      >
        {messagesQuery.hasNextPage && (
          <button
            onClick={() => void loadOlderMessages()}
            className="mx-auto mb-4 block rounded-full border border-line bg-panel px-4 py-2 text-sm text-muted"
          >
            Load older
          </button>
        )}
        <div
          style={{ height: virtualizer.getTotalSize(), position: "relative" }}
        >
          {rows.map((row) => {
            const message = messages[row.index];
            const mine = message.senderId === currentUser.id;
            const sender =
              message.sender ?? usersMap[message.senderId] ?? undefined;
            const readAt =
              mine &&
              latestOtherRead.iso &&
              latestOtherRead.ms >= Date.parse(message.createdAt)
                ? latestOtherRead.iso
                : undefined;

            return (
              <div
                key={row.key}
                data-index={row.index}
                ref={virtualizer.measureElement}
                className={clsx(
                  "absolute left-0 top-0 flex w-full gap-2 py-1",
                  mine ? "justify-end" : "justify-start",
                )}
                style={{ transform: `translateY(${row.start}px)` }}
              >
                <MessageBubble
                  message={message}
                  sender={sender}
                  mine={mine}
                  readAt={readAt}
                />
              </div>
            );
          })}
        </div>
      </div>

      <MessageComposer
        chatId={chat.id}
        currentUser={currentUser}
        onMessageSent={onMessageSent}
      />
    </div>
  );
}
