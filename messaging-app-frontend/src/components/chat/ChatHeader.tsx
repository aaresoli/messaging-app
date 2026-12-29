import { useMemo } from "react";
import { useChatTyping, useSocketStatus } from "../../contexts/SocketProvider";
import { resolveOtherMembers } from "../../lib/chats";
import { formatRelative, fullName } from "../../lib/time";
import type { Chat, UsersMap } from "../../types";
import { Avatar, GroupAvatar } from "../Avatar";
import { ArrowLeft } from "../Icons";

export function ChatHeader({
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
        aria-label="Back to chats"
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
        <span className={`h-2 w-2 rounded-full ${connectionClass}`} />
        {connectionLabel}
      </div>
    </header>
  );
}
