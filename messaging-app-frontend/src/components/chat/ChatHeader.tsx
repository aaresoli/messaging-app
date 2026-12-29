import { Suspense, lazy, useMemo, useState } from "react";
import { useChatTyping, useSocketStatus } from "../../contexts/SocketProvider";
import { resolveOtherMembers } from "../../lib/chats";
import { formatRelative, fullName } from "../../lib/time";
import type { Chat, UsersMap } from "../../types";
import { Avatar, GroupAvatar } from "../Avatar";
import { ArrowLeft } from "../Icons";

const ChatDetails = lazy(() => import("./ChatDetails"));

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
  const [detailsOpen, setDetailsOpen] = useState(false);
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
      <button
        onClick={() => setDetailsOpen(true)}
        aria-haspopup="dialog"
        title={chat.isGroup ? "Group details" : "Chat details"}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left"
      >
        {chat.isGroup ? (
          <GroupAvatar users={others} />
        ) : (
          <Avatar user={others[0]} />
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{chat.name}</span>
          <span className="block truncate text-sm text-muted">
            {typingLabel ??
              (chat.isGroup
                ? `${chat.memberIds.length} ${chat.memberIds.length === 1 ? "member" : "members"}`
                : others[0]?.isOnline
                  ? "Online"
                  : `Last seen ${formatRelative(others[0]?.lastSeen)}`)}
          </span>
        </span>
      </button>
      <div className="hidden items-center gap-2 rounded-full border border-line bg-paper px-3 py-1 text-xs text-muted sm:flex">
        <span className={`h-2 w-2 rounded-full ${connectionClass}`} />
        {connectionLabel}
      </div>
      {detailsOpen && (
        <Suspense fallback={null}>
          <ChatDetails
            chat={chat}
            currentUserId={currentUserId}
            usersMap={usersMap}
            onClose={() => setDetailsOpen(false)}
          />
        </Suspense>
      )}
    </header>
  );
}
