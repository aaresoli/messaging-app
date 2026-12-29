import { useState } from "react";
import { isChatArchived } from "../../lib/chats";
import type { Chat, UsersMap } from "../../types";
import { Archive, ChevronRight } from "./ChatIcons";
import { ChatRow } from "./ChatRow";

export function ChatList({
  chats,
  currentUserId,
  usersMap,
  activeChatId,
  searching,
  onSelect,
}: {
  chats: Chat[];
  currentUserId: string;
  usersMap: UsersMap;
  activeChatId: string | null;
  searching: boolean;
  onSelect: (chatId: string) => void;
}) {
  const [opened, setOpened] = useState(false);
  const archived = chats.filter(isChatArchived);
  // A search result must not stay hidden.
  const showArchived = opened || searching;

  const row = (chat: Chat) => (
    <ChatRow
      key={chat.id}
      chat={chat}
      currentUserId={currentUserId}
      usersMap={usersMap}
      active={chat.id === activeChatId}
      onSelect={onSelect}
    />
  );

  return (
    <>
      {chats.filter((chat) => !isChatArchived(chat)).map(row)}
      {archived.length > 0 && (
        <button
          onClick={() => setOpened(!showArchived)}
          aria-expanded={showArchived}
          disabled={searching}
          className="flex w-full items-center gap-3 border-b border-line/70 px-4 py-3 text-left text-sm font-semibold text-muted transition hover:bg-paper"
        >
          <Archive size={18} />
          <span className="flex-1">Archived ({archived.length})</span>
          <ChevronRight size={18} className={showArchived ? "rotate-90" : ""} />
        </button>
      )}
      {showArchived && archived.map(row)}
    </>
  );
}
