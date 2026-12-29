import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import { Avatar } from "../components/Avatar";
import { LogOut, MessageCircle, Plus, Search, Settings, Users } from "../components/Icons";
import { ChatPane } from "../components/chat/ChatPane";
import { ChatList } from "../components/chat/ChatList";
import { MessageAlerts } from "../components/chat/MessageAlerts";
import { MobileNav, RailButton } from "../components/chat/NavButtons";
import { SearchResults } from "../components/chat/SearchResults";
import { Placeholder, RowsLoading } from "../components/Placeholders";
import { useAuth } from "../contexts/AuthProvider";
import { SocketProvider, moveChatToTopOrUpdate, useSocketActions } from "../contexts/SocketProvider";
import { apiFetch } from "../lib/api";
import "../lib/groups";
import { isChatArchived, sortChats } from "../lib/chats";
import { useIsWide } from "../lib/media";
import type { JumpTarget } from "../lib/messageWindow";
import { useQuery, useQueryClient } from "../lib/query";
import { fullName } from "../lib/time";
import type { Chat, ChatsResponse, Message, User, UsersMap } from "../types";

const GroupDialog = lazy(() => import("../components/GroupDialog"));
const ProfilePanel = lazy(() => import("../components/ProfilePanel"));
const QuickSwitcher = lazy(() => import("../components/QuickSwitcher"));

const SHORTCUT = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘ K" : "Ctrl K";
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
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [composerFocus, setComposerFocus] = useState(0);
  const wide = useIsWide();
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
    enabled: panel === "users" || groupOpen || switcherOpen,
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

  const jumpToChat = useCallback((chatId: string) => {
    setActiveChatId(chatId);
    setJump(null);
    setPanel("chats");
    setMobileChatOpen(true);
    setSwitcherOpen(false);
    setComposerFocus((count) => count + 1);
  }, []);

  useEffect(() => {
    if (composerFocus > 0) document.getElementById("message-input")?.focus();
  }, [composerFocus]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      // Closes it when it is open, and leaves any other dialog alone.
      setSwitcherOpen(!document.querySelector("dialog[open], [aria-modal='true']"));
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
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
      jumpToChat(result.chat.id);
      return true;
    } catch (error) {
      setPeopleError(
        error instanceof Error ? error.message : "Unable to start chat",
      );
      return false;
    }
  };

  return (
    <main className="h-dvh overflow-hidden bg-paper p-0 text-ink md:p-4">
      <div className="mx-auto flex h-full max-w-7xl overflow-hidden border-line bg-panel shadow-[0_30px_90px_rgba(21,23,26,.12)] md:rounded-lg md:border">
        <nav
          aria-label="Main"
          className="hidden w-[72px] shrink-0 flex-col items-center border-r border-line bg-ink py-4 text-panel md:flex"
        >
          <span className="mb-8 grid h-11 w-11 place-items-center rounded-full bg-[#fffaf2] text-[#15171a]">
            <MessageCircle size={21} />
          </span>
          <RailButton
            label="Chats"
            active={panel === "chats"}
            icon={<MessageCircle size={20} />}
            onClick={() => setPanel("chats")}
          />
          <RailButton
            label="People"
            active={panel === "users"}
            icon={<Users size={20} />}
            onClick={() => setPanel("users")}
          />
          <RailButton
            label="Profile and settings"
            active={panel === "profile"}
            icon={<Settings size={20} />}
            onClick={() => setPanel("profile")}
          />
          <button
            onClick={() => void logout()}
            className="mt-auto grid h-10 w-10 place-items-center rounded-md text-panel/70 transition hover:bg-panel/10 hover:text-panel"
            title="Log out"
            aria-label="Log out"
          >
            <LogOut size={20} />
          </button>
        </nav>

        <aside
          className={`h-full w-full shrink-0 flex-col border-r border-line bg-panel md:flex md:w-[22rem] ${mobileChatOpen ? "hidden" : "flex"}`}
        >
          <div className="flex h-[68px] shrink-0 items-center justify-between border-b border-line px-4">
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
                aria-label="Create group"
              >
                <Plus size={20} />
              </button>
            )}
          </div>

          {panel !== "profile" && (
            <div className="flex shrink-0 gap-2 border-b border-line p-3">
              <label className="field flex h-11 min-w-0 flex-1 items-center gap-2 rounded-md bg-paper px-3 text-muted">
                <Search size={18} className="shrink-0" />
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  aria-label={panel === "users" ? "Search people" : "Search chats"}
                  className="w-full bg-transparent text-base text-ink md:text-sm"
                  placeholder={
                    panel === "users" ? "Search people" : "Search chats"
                  }
                />
              </label>
              <button
                onClick={() => setSwitcherOpen(true)}
                title="Go to a chat or person"
                aria-label="Go to a chat or person"
                aria-keyshortcuts="Control+K Meta+K"
                className="hidden h-11 shrink-0 rounded-md bg-paper px-3 text-xs font-semibold text-muted transition hover:text-ink md:block"
              >
                {SHORTCUT}
              </button>
            </div>
          )}

          <div className="row-list scrollbar-soft min-h-0 flex-1 overflow-y-auto pb-16 md:pb-0">
            {panel === "users" && peopleError && (
              <p role="alert" className="border-b border-coral/30 bg-coral/10 px-4 py-2 text-sm text-coral">
                {peopleError}
              </p>
            )}
            {panel === "users" && usersQuery.isError && (
              <Placeholder
                title="People did not load"
                action={{ label: "Try again", onClick: () => void usersQuery.refetch() }}
              >
                Check your connection.
              </Placeholder>
            )}
            {panel === "users" && usersQuery.isLoading && <RowsLoading label="Loading people" />}
            {panel === "users" && usersQuery.data && filteredUsers.length === 0 && (
              <Placeholder title={normalizedSearch ? "No one by that name" : "No one else is here yet"}>
                {normalizedSearch ? "Try a shorter name." : "People show up here once they sign up."}
              </Placeholder>
            )}
            {panel === "chats" && chatsQuery.isLoading && <RowsLoading label="Loading chats" />}
            {panel === "chats" && chatsQuery.isError && chats.length === 0 && (
              <Placeholder
                title="Chats did not load"
                action={{ label: "Try again", onClick: () => void chatsQuery.refetch() }}
              >
                Check your connection.
              </Placeholder>
            )}
            {panel === "chats" && chatsQuery.data && filteredChats.length === 0 && !normalizedSearch && (
              <Placeholder
                title="No chats yet"
                action={{ label: "Find people", onClick: () => setPanel("users") }}
              >
                Pick someone to write to, or start a group.
              </Placeholder>
            )}
            {panel === "chats" && chatsQuery.data && filteredChats.length === 0 && normalizedSearch && (
              <p className="flex items-center justify-between gap-3 px-4 py-4 text-sm text-muted">
                No chat by that name.
                <button onClick={() => setPanel("users")} className="shrink-0 font-semibold text-fern">
                  Search people
                </button>
              </p>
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
                <p className="font-serif text-4xl">
                  {chatsQuery.isLoading ? "Opening your chats" : "Your messages open here"}
                </p>
              </div>
            </div>
          )}
        </section>
      </div>

      {groupOpen && (
        <Suspense fallback={null}>
          <GroupDialog
            users={usersList}
            loading={usersQuery.isLoading}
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

      {switcherOpen && (
        <Suspense fallback={null}>
          <QuickSwitcher
            chats={chats}
            users={usersList}
            usersMap={usersMap}
            currentUserId={user.id}
            onPickChat={jumpToChat}
            onPickPerson={startDirectChat}
            onClose={() => setSwitcherOpen(false)}
          />
        </Suspense>
      )}

      <MessageAlerts
        chats={chatsQuery.data}
        usersMap={usersMap}
        currentUserId={user.id}
        openChatId={wide || mobileChatOpen ? effectiveChatId : null}
        onOpenChat={jumpToChat}
      />

      <nav aria-label="Main" className={`fixed bottom-0 left-0 right-0 h-16 grid-cols-4 border-t border-line bg-panel md:hidden ${mobileChatOpen ? "hidden" : "grid"}`}>
        <MobileNav
          label="Chats"
          active={panel === "chats"}
          onClick={() => {
            setPanel("chats");
            setMobileChatOpen(false);
          }}
          icon={<MessageCircle />}
        />
        <MobileNav
          label="People"
          active={panel === "users"}
          onClick={() => {
            setPanel("users");
            setMobileChatOpen(false);
          }}
          icon={<Users />}
        />
        <MobileNav
          label="Profile"
          active={panel === "profile"}
          onClick={() => {
            setPanel("profile");
            setMobileChatOpen(false);
          }}
          icon={<Settings />}
        />
        <MobileNav label="Log out" onClick={() => void logout()} icon={<LogOut />} />
      </nav>
    </main>
  );
}
