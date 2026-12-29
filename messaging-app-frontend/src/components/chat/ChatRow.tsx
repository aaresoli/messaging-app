import { memo, useMemo } from "react";
import { previewText, resolveOtherMembers } from "../../lib/chats";
import { formatRelative } from "../../lib/time";
import type { Chat, UsersMap } from "../../types";
import { Avatar, GroupAvatar } from "../Avatar";

export const ChatRow = memo(function ChatRow({
  chat,
  currentUserId,
  usersMap,
  active,
  onSelect,
}: {
  chat: Chat;
  currentUserId: string;
  usersMap: UsersMap;
  active: boolean;
  onSelect: (chatId: string) => void;
}) {
  const others = useMemo(
    () => resolveOtherMembers(chat, currentUserId, usersMap),
    [chat, currentUserId, usersMap],
  );
  return (
    <button
      onClick={() => onSelect(chat.id)}
      aria-current={active ? "true" : undefined}
      className={`flex w-full items-center gap-3 border-b border-line/70 px-4 py-3 text-left transition hover:bg-paper${active ? " bg-fern-soft" : ""}`}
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
          <span className="sr-only"> unread</span>
        </span>
      )}
    </button>
  );
});
