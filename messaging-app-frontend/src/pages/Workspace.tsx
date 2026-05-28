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
  Camera,
  Check,
  Image as ImageIcon,
  LogOut,
  MessageCircle,
  Plus,
  Search,
  SendHorizontal,
  Settings,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import {
  FormEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Avatar, GroupAvatar } from "../components/Avatar";
import { useAuth } from "../contexts/AuthProvider";
import { useSocket } from "../contexts/SocketProvider";
import { apiFetch } from "../lib/api";
import {
  createOptimisticMessage,
  getMessageStatusLabel,
} from "../lib/messages";
import { formatRelative, formatTime, fullName } from "../lib/time";
import type { Chat, Message, MessagesPage, User } from "../types";

type MessagesInfiniteData = {
  pages: MessagesPage[];
  pageParams: unknown[];
};

const otherMembers = (chat: Chat, userId: string) =>
  chat.members
    .filter((member) => member.user.id !== userId)
    .map((member) => member.user);

const previewText = (message: Message | null) => {
  if (!message) return "No messages yet";
  if (message.type === "IMAGE") return "Sent an image";
  return message.content;
};

const sortChats = (chats: Chat[]) =>
  [...chats].sort(
    (a, b) => +new Date(b.lastMessageAt) - +new Date(a.lastMessageAt),
  );

export default function Workspace() {
  const { user, logout, refreshUser } = useAuth();
  const socket = useSocket();
  const queryClient = useQueryClient();
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [panel, setPanel] = useState<"chats" | "users" | "profile">("chats");
  const [search, setSearch] = useState("");
  const [groupOpen, setGroupOpen] = useState(false);
  const [mobileChatOpen, setMobileChatOpen] = useState(false);
  const [peopleError, setPeopleError] = useState<string | null>(null);

  const chatsQuery = useQuery({
    queryKey: ["chats"],
    queryFn: async () =>
      sortChats((await apiFetch<{ chats: Chat[] }>("/api/chats")).chats),
  });

  const usersQuery = useQuery({
    queryKey: ["users"],
    queryFn: async () =>
      (await apiFetch<{ users: User[] }>("/api/users")).users,
  });

  const chats = useMemo(() => chatsQuery.data ?? [], [chatsQuery.data]);
  const activeChat = chats.find((chat) => chat.id === activeChatId) ?? null;

  useEffect(() => {
    if (!activeChatId && chats[0]) setActiveChatId(chats[0].id);
  }, [activeChatId, chats]);

  useEffect(() => {
    if (!activeChatId) return;
    socket.joinChat(activeChatId);
    void apiFetch<void>(`/api/chats/${activeChatId}/read`, {
      method: "POST",
    }).then(() => {
      queryClient.setQueryData<Chat[]>(["chats"], (old) =>
        old?.map((chat) =>
          chat.id === activeChatId ? { ...chat, unreadCount: 0 } : chat,
        ),
      );
    });
    return () => socket.leaveChat(activeChatId);
  }, [activeChatId, queryClient, socket]);

  if (!user) return null;

  const filteredChats = chats.filter((chat) =>
    chat.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const filteredUsers = (usersQuery.data ?? []).filter((item) =>
    fullName(item).toLowerCase().includes(search.trim().toLowerCase()),
  );

  const startDirectChat = async (otherUserId: string) => {
    setPeopleError(null);
    try {
      const result = await apiFetch<{ chat: Chat }>("/api/chats/direct", {
        method: "POST",
        body: { otherUserId },
      });
      queryClient.setQueryData<Chat[]>(["chats"], (old) =>
        sortChats([result.chat, ...(old ?? [])]),
      );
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
                  active={chat.id === activeChatId}
                  onClick={() => {
                    setActiveChatId(chat.id);
                    setMobileChatOpen(true);
                  }}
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
              chat={activeChat}
              currentUser={user}
              onBack={() => setMobileChatOpen(false)}
              onMessageSent={(message) => {
                queryClient.setQueryData<Chat[]>(["chats"], (old) =>
                  sortChats(
                    (old ?? []).map((chat) =>
                      chat.id === message.chatId
                        ? {
                            ...chat,
                            lastMessage: message,
                            lastMessageAt: message.createdAt,
                          }
                        : chat,
                    ),
                  ),
                );
              }}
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
          users={usersQuery.data ?? []}
          onClose={() => setGroupOpen(false)}
          onCreated={(chat) => {
            queryClient.setQueryData<Chat[]>(["chats"], (old) =>
              sortChats([chat, ...(old ?? [])]),
            );
            setActiveChatId(chat.id);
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

function ChatRow({
  chat,
  currentUserId,
  active,
  onClick,
}: {
  chat: Chat;
  currentUserId: string;
  active: boolean;
  onClick: () => void;
}) {
  const others = otherMembers(chat, currentUserId);
  return (
    <button
      onClick={onClick}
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
}

function ChatPane({
  chat,
  currentUser,
  onBack,
  onMessageSent,
}: {
  chat: Chat;
  currentUser: User;
  onBack: () => void;
  onMessageSent: (message: Message) => void;
}) {
  const queryClient = useQueryClient();
  const socket = useSocket();
  const [draft, setDraft] = useState("");
  const [image, setImage] = useState<File | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [failedSend, setFailedSend] = useState<{
    clientMessageId: string;
    formData: FormData;
  } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const olderScrollSnapshotRef = useRef<{ height: number; top: number } | null>(
    null,
  );
  const currentChatRef = useRef<string | null>(null);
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
  }, [chat.id]);

  const messagesQuery = useInfiniteQuery({
    queryKey: ["messages", chat.id],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const cursor = pageParam ? `&cursor=${pageParam}` : "";
      return apiFetch<MessagesPage>(
        `/api/chats/${chat.id}/messages?limit=30${cursor}`,
      );
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });

  const messages = useMemo(
    () => messagesQuery.data?.pages.flatMap((page) => page.messages) ?? [],
    [messagesQuery.data],
  );

  const virtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 78,
    overscan: 12,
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
      requestAnimationFrame(() => {
        scroll.scrollTop = scroll.scrollHeight;
      });
      return;
    }

    const distanceFromBottom =
      scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
    if (distanceFromBottom > 240) return;
    requestAnimationFrame(() => {
      scroll.scrollTop = scroll.scrollHeight;
    });
  }, [chat.id, messages.length]);

  const sendMutation = useMutation({
    mutationFn: async (formData: FormData) =>
      (
        await apiFetch<{ message: Message }>(`/api/chats/${chat.id}/messages`, {
          method: "POST",
          body: formData,
        })
      ).message,
    onSuccess: (message, formData) => {
      const clientMessageId = String(
        formData.get("clientMessageId") ?? message.clientMessageId ?? "",
      );
      setSendError(null);
      setFailedSend((current) =>
        current?.clientMessageId === clientMessageId ? null : current,
      );
      revokeObjectUrl(clientMessageId);
      queryClient.setQueryData<MessagesInfiniteData>(
        ["messages", chat.id],
        (old) => {
          if (!old) return old;
          const pages = [...old.pages];
          const lastPage = pages[pages.length - 1] ?? {
            messages: [],
            nextCursor: null,
          };
          pages[pages.length - 1] = {
            ...lastPage,
            messages: [
              ...lastPage.messages.filter(
                (item) =>
                  item.id !== message.id &&
                  item.clientMessageId !== message.clientMessageId,
              ),
              message,
            ],
          };
          return { ...old, pages };
        },
      );
      onMessageSent(message);
    },
    onError: (error, formData) => {
      const clientMessageId = String(formData.get("clientMessageId") ?? "");
      setSendError(error instanceof Error ? error.message : "Message failed");
      if (clientMessageId) {
        setFailedSend({ clientMessageId, formData });
        queryClient.setQueryData<MessagesInfiniteData>(
          ["messages", chat.id],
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
      }
    },
  });

  const retryFailedSend = () => {
    if (!failedSend || sendMutation.isPending) return;
    setSendError(null);
    queryClient.setQueryData<MessagesInfiniteData>(
      ["messages", chat.id],
      (old) => {
        if (!old) return old;
        return {
          ...old,
          pages: old.pages.map((page) => ({
            ...page,
            messages: page.messages.map((message) =>
              message.clientMessageId === failedSend.clientMessageId
                ? { ...message, status: "SENDING" }
                : message,
            ),
          })),
        };
      },
    );
    sendMutation.mutate(failedSend.formData);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if ((!draft.trim() && !image) || sendMutation.isPending) return;

    const clientMessageId = crypto.randomUUID();
    const imageUrl = image ? URL.createObjectURL(image) : null;
    if (imageUrl) objectUrlsRef.current.set(clientMessageId, imageUrl);
    const optimistic = createOptimisticMessage({
      chatId: chat.id,
      currentUser,
      clientMessageId,
      draft,
      image,
      imageUrl,
    });

    queryClient.setQueryData<MessagesInfiniteData>(
      ["messages", chat.id],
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

    const formData = new FormData();
    formData.append("clientMessageId", clientMessageId);
    formData.append("type", image ? "IMAGE" : "TEXT");
    if (image) formData.append("image", image);
    else formData.append("content", draft.trim());

    setDraft("");
    setImage(null);
    if (fileRef.current) fileRef.current.value = "";
    sendMutation.mutate(formData);
    socket.stopTyping(chat.id);
  };

  const others = otherMembers(chat, currentUser.id);
  const typingUsers = (socket.typingByChat[chat.id] ?? [])
    .map(
      (userId) =>
        chat.members.find((member) => member.user.id === userId)?.user,
    )
    .filter(Boolean) as User[];
  const typingLabel =
    typingUsers.length === 1
      ? `${fullName(typingUsers[0])} is typing`
      : typingUsers.length > 1
        ? `${typingUsers.length} people are typing`
        : null;
  const readMap = socket.lastReadByChat[chat.id] ?? {};
  const connectionLabel =
    socket.status === "connected"
      ? "Live"
      : socket.status === "connecting"
        ? "Connecting"
        : socket.status === "error"
          ? "Connection issue"
          : "Offline";
  const connectionClass =
    socket.status === "connected"
      ? "bg-fern"
      : socket.status === "connecting"
        ? "bg-coral"
        : "bg-muted";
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
                ? `${chat.members.length} members`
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
            const readAt = mine
              ? Object.entries(readMap).find(
                  ([userId, value]) =>
                    userId !== currentUser.id &&
                    new Date(value).getTime() >=
                      new Date(message.createdAt).getTime(),
                )?.[1]
              : undefined;
            const statusLabel = getMessageStatusLabel(message, readAt);
            return (
              <div
                key={message.id}
                data-index={row.index}
                ref={virtualizer.measureElement}
                className={clsx(
                  "absolute left-0 top-0 flex w-full gap-2 py-1",
                  mine ? "justify-end" : "justify-start",
                )}
                style={{ transform: `translateY(${row.start}px)` }}
              >
                {!mine && <Avatar user={message.sender} size="sm" />}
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
              </div>
            );
          })}
        </div>
      </div>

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
              socket.startTyping(chat.id);
            }}
            onBlur={() => socket.stopTyping(chat.id)}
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
    </div>
  );
}

function GroupDialog({
  users,
  onClose,
  onCreated,
}: {
  users: User[];
  onClose: () => void;
  onCreated: (chat: Chat) => void;
}) {
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      const result = await apiFetch<{ chat: Chat }>("/api/chats/group", {
        method: "POST",
        body: { name, memberIds: selected },
      });
      onCreated(result.chat);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create group");
    }
  };

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4">
      <form
        onSubmit={submit}
        className="w-full max-w-md rounded-lg border border-line bg-panel p-5 shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-serif text-3xl">New group</h2>
          <button
            type="button"
            onClick={onClose}
            className="grid h-9 w-9 place-items-center rounded-md"
          >
            <X size={18} />
          </button>
        </div>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={40}
          className="mb-3 h-11 w-full rounded-md border border-line bg-paper px-3 outline-none focus:border-fern"
          placeholder="Group name"
        />
        <div className="scrollbar-soft max-h-72 overflow-y-auto border-y border-line">
          {users.map((user) => (
            <label
              key={user.id}
              className="flex items-center gap-3 border-b border-line/60 py-3"
            >
              <input
                type="checkbox"
                checked={selected.includes(user.id)}
                onChange={(event) =>
                  setSelected((current) =>
                    event.target.checked
                      ? [...current, user.id]
                      : current.filter((item) => item !== user.id),
                  )
                }
              />
              <Avatar user={user} size="sm" />
              <span>{fullName(user)}</span>
            </label>
          ))}
        </div>
        {error && <p className="mt-3 text-sm text-coral">{error}</p>}
        <button
          disabled={!name.trim() || selected.length === 0}
          className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-md bg-fern font-semibold text-white disabled:opacity-50"
        >
          <UserPlus size={18} /> Create group
        </button>
      </form>
    </div>
  );
}

function ProfilePanel({
  user,
  refreshUser,
}: {
  user: User;
  refreshUser: () => Promise<void>;
}) {
  const [about, setAbout] = useState(user.about ?? "");
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const saveAbout = async () => {
    setSaving(true);
    try {
      await apiFetch<{ user: User }>("/api/users/me/about", {
        method: "PATCH",
        body: { about },
      });
      await refreshUser();
    } finally {
      setSaving(false);
    }
  };

  const uploadAvatar = async (file: File | undefined) => {
    if (!file) return;
    const formData = new FormData();
    formData.append("avatar", file);
    await apiFetch<{ user: User }>("/api/users/me/avatar", {
      method: "POST",
      body: formData,
    });
    await refreshUser();
  };

  return (
    <div className="p-5">
      <div className="mb-6 flex flex-col items-center">
        <Avatar user={user} size="lg" />
        <button
          onClick={() => fileRef.current?.click()}
          className="mt-3 inline-flex items-center gap-2 rounded-md border border-line px-3 py-2 text-sm font-semibold"
        >
          <Camera size={16} /> Change photo
        </button>
        <input
          ref={fileRef}
          hidden
          type="file"
          accept="image/*"
          onChange={(event) => void uploadAvatar(event.target.files?.[0])}
        />
      </div>
      <div className="space-y-2 border-t border-line pt-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">
          Name
        </p>
        <p className="text-lg font-semibold">{fullName(user)}</p>
      </div>
      <div className="mt-5 space-y-2 border-t border-line pt-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">
          About
        </p>
        <textarea
          value={about}
          onChange={(event) => setAbout(event.target.value)}
          maxLength={160}
          rows={4}
          className="w-full resize-none rounded-md border border-line bg-paper p-3 outline-none focus:border-fern"
        />
        <button
          disabled={saving}
          onClick={() => void saveAbout()}
          className="inline-flex h-10 items-center gap-2 rounded-md bg-ink px-4 text-sm font-semibold text-panel disabled:opacity-50"
        >
          <Check size={16} /> Save
        </button>
      </div>
    </div>
  );
}
