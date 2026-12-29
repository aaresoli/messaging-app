import { memo, useMemo, useState } from "react";
import { isChatMuted, previewText, resolveOtherMembers } from "../../lib/chats";
import { formatRelative } from "../../lib/time";
import type { Chat, UsersMap } from "../../types";
import { Avatar, GroupAvatar } from "../Avatar";
import { BellOff, Pin } from "./ChatIcons";
import { ChatMenu } from "./ChatMenu";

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
  const [menuOpen, setMenuOpen] = useState(false);
  const muted = isChatMuted(chat);
  return (
    // A right click, a long press and the keyboard's menu key all open the same menu as the button.
    <div
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuOpen(true);
      }}
      className={`group flex items-center border-b border-line/70 transition hover:bg-paper${active ? " bg-fern-soft" : ""}`}
    >
      <button
        onClick={() => onSelect(chat.id)}
        aria-current={active ? "true" : undefined}
        className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 text-left"
      >
        {chat.isGroup ? (
          <GroupAvatar users={others} />
        ) : (
          <Avatar user={others[0]} />
        )}
        <span className="min-w-0 flex-1">
          <span className="flex items-center justify-between gap-3">
            <span className="truncate font-semibold">{chat.name}</span>
            <span className="flex shrink-0 items-center gap-1 text-xs text-muted">
              {chat.ext?.pinned && (
                <>
                  <Pin size={13} />
                  <span className="sr-only">Pinned</span>
                </>
              )}
              {muted && (
                <>
                  <BellOff size={13} />
                  <span className="sr-only">Muted</span>
                </>
              )}
              {formatRelative(chat.lastMessageAt)}
            </span>
          </span>
          <span className="mt-1 block truncate text-sm text-muted">
            {previewText(chat.lastMessage)}
          </span>
        </span>
        {chat.unreadCount > 0 && (
          <span
            className={
              muted
                ? "text-xs text-muted"
                : "grid h-6 min-w-6 place-items-center rounded-full bg-coral px-2 text-xs font-bold text-white"
            }
          >
            {chat.unreadCount}
            <span className="sr-only"> unread</span>
          </span>
        )}
      </button>
      <ChatMenu chat={chat} open={menuOpen} setOpen={setMenuOpen} />
    </div>
  );
});
