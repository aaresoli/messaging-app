import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import { Avatar } from "../components/Avatar";
import { LogOut, MessageCircle, Plus, Search, Settings, Users } from "../components/Icons";
import { ChatPane } from "../components/chat/ChatPane";
import { ChatList } from "../components/chat/ChatList";
import { MobileNav, RailButton } from "../components/chat/NavButtons";
import { SearchResults } from "../components/chat/SearchResults";
import { useAuth } from "../contexts/AuthProvider";
import { SocketProvider, moveChatToTopOrUpdate, useSocketActions } from "../contexts/SocketProvider";
import { apiFetch } from "../lib/api";
import "../lib/groups";
import { isChatArchived, sortChats } from "../lib/chats";
import type { JumpTarget } from "../lib/messageWindow";
import { useQuery, useQueryClient } from "../lib/query";
import { fullName } from "../lib/time";
import type { Chat, ChatsResponse, Message, User, UsersMap } from "../types";

const GroupDialog = lazy(() => import("../components/GroupDialog"));
const ProfilePanel = lazy(() => import("../components/ProfilePanel"));

const EMPTY_CHATS: Chat[] = [];
const EMPTY_USERS_MAP: UsersMap = {};
const EMPTY_USERS_LIST: User[] = [];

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
  const [activeChatId, setActiveChatId] = useState<string | null | undefined>();
  const [jump, setJump] = useState<JumpTarget | null>(null);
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

  // The first chat opens by itself once. After that, chats changing places must not switch the open one.
  const firstChatId = chats.find((chat) => !isChatArchived(chat))?.id;
  if (activeChatId === undefined && firstChatId) setActiveChatId(firstChatId);
  const effectiveChatId = activeChatId ?? null;

  const activeChat = useMemo(
    () => chats.find((chat) => chat.id === effectiveChatId) ?? null,
    [chats, effectiveChatId],
  );

  // The open chat is gone: this person left it, or was removed.
  if (activeChatId && chatsQuery.data && !activeChat) {
    setActiveChatId(null);
    setMobileChatOpen(false);
  }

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
    setJump(null);
    setMobileChatOpen(true);
  }, []);

  const handleOpenMessage = useCallback((target: JumpTarget) => {
    setActiveChatId(target.chatId);
    setJump(target);
    setMobileChatOpen(true);
  }, []);

  const handleJumpEnd = useCallback(() => setJump(null), []);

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
        return sortChats([result.chat, ...without]);
      });
      setActiveChatId(result.chat.id);
      setJump(null);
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
          className={`h-full w-full shrink-0 border-r border-line bg-panel md:w-[22rem] ${mobileChatOpen ? "hidden md:block" : ""}`}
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
            {panel === "chats" && (
              <ChatList
                chats={filteredChats}
                currentUserId={user.id}
                usersMap={usersMap}
                activeChatId={effectiveChatId}
                searching={normalizedSearch !== ""}
                onSelect={handleSelectChat}
              />
            )}
            {panel === "chats" && normalizedSearch && (
              <SearchResults
                query={search.trim()}
                currentUserId={user.id}
                onOpen={handleOpenMessage}
              />
            )}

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
              <Suspense fallback={null}>
                <ProfilePanel user={user} refreshUser={refreshUser} />
              </Suspense>
            )}
          </div>
        </aside>

        <section
          className={`h-full min-w-0 flex-1 ${!mobileChatOpen ? "hidden md:block" : ""}`}
        >
          {activeChat ? (
            <ChatPane
              key={activeChat.id}
              chat={activeChat}
              currentUser={user}
              usersMap={usersMap}
              onBack={() => setMobileChatOpen(false)}
              onMessageSent={handleMessageSent}
              jump={jump?.chatId === activeChat.id ? jump : null}
              onJumpEnd={handleJumpEnd}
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
        <Suspense fallback={null}>
          <GroupDialog
            users={usersList}
            onClose={() => setGroupOpen(false)}
            onCreated={(result) => {
              queryClient.setQueryData<UsersMap>(["usersMap"], (old) => ({
                ...(old ?? {}),
                ...result.users,
              }));
              queryClient.setQueryData<Chat[]>(["chats"], (old) =>
                sortChats([
                  result.chat,
                  ...(old ?? EMPTY_CHATS).filter((c) => c.id !== result.chat.id),
                ]),
              );
              setActiveChatId(result.chat.id);
              setMobileChatOpen(true);
              setGroupOpen(false);
            }}
          />
        </Suspense>
      )}

      <nav className={`fixed bottom-0 left-0 right-0 h-16 grid-cols-4 border-t border-line bg-panel md:hidden ${mobileChatOpen ? "hidden" : "grid"}`}>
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
