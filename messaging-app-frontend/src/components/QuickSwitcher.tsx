import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { findSwitcherItems } from "../lib/switcher";
import type { Chat, User, UsersMap } from "../types";
import { resolveOtherMembers } from "../lib/chats";
import { Avatar, GroupAvatar } from "./Avatar";
import { Dialog } from "./Dialog";
import { Search } from "./Icons";

export default function QuickSwitcher({
  chats,
  users,
  usersMap,
  currentUserId,
  onPickChat,
  onPickPerson,
  onClose,
}: {
  chats: Chat[];
  users: User[];
  usersMap: UsersMap;
  currentUserId: string;
  onPickChat: (chatId: string) => void;
  /** Resolves to false when the chat could not be started. */
  onPickPerson: (userId: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const items = useMemo(
    () => findSwitcherItems(query, chats, users, currentUserId),
    [chats, currentUserId, query, users],
  );
  const selected = Math.min(index, items.length - 1);

  useEffect(() => {
    document.getElementById(`switch-${selected}`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const pick = async (item: (typeof items)[number] | undefined) => {
    if (!item || busy) return;
    if (item.kind === "chat") {
      onPickChat(item.id);
      return;
    }
    setBusy(true);
    setFailed(false);
    if (!(await onPickPerson(item.id))) {
      setFailed(true);
      setBusy(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (items.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setIndex((selected + step + items.length) % items.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      void pick(items[selected]);
    }
  };

  return (
    <Dialog label="Go to a chat or person" onClose={onClose} className="mx-auto mt-[12dvh]">
      <div className="flex h-14 items-center gap-3 border-b border-line px-4 text-muted">
        <Search size={18} className="shrink-0" />
        <input
          data-autofocus
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setIndex(0);
          }}
          onKeyDown={handleKeyDown}
          role="combobox"
          aria-label="Chat or person"
          aria-expanded={items.length > 0}
          aria-controls="switch-list"
          aria-autocomplete="list"
          aria-activedescendant={items.length > 0 ? `switch-${selected}` : undefined}
          autoComplete="off"
          className="h-full w-full bg-transparent text-base text-ink focus-visible:outline-none!"
          placeholder="Go to a chat or person"
        />
      </div>
      <ul
        id="switch-list"
        role="listbox"
        aria-label="Chats and people"
        className="scrollbar-soft max-h-[min(24rem,55dvh)] overflow-y-auto p-2"
      >
        {items.map((item, position) => (
          <li
            key={item.id}
            id={`switch-${position}`}
            role="option"
            aria-selected={position === selected}
            onMouseMove={() => setIndex(position)}
            onClick={() => void pick(item)}
            className={`flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 ${
              position === selected ? "bg-fern-soft" : ""
            }`}
          >
            <span className="flex w-[4.5rem] shrink-0 justify-center" aria-hidden="true">
              {item.kind === "person" ? (
                <Avatar user={item.user} size="sm" />
              ) : item.chat.isGroup ? (
                <GroupAvatar users={resolveOtherMembers(item.chat, currentUserId, usersMap).slice(0, 2)} />
              ) : (
                <Avatar
                  user={resolveOtherMembers(item.chat, currentUserId, usersMap)[0]}
                  size="sm"
                />
              )}
            </span>
            <span className="min-w-0 flex-1 truncate font-semibold">{item.name}</span>
            <span className="shrink-0 text-xs text-muted">
              {item.kind === "person"
                ? "New chat"
                : item.chat.unreadCount > 0
                  ? `${item.chat.unreadCount} unread`
                  : item.chat.isGroup
                    ? "Group"
                    : ""}
            </span>
          </li>
        ))}
      </ul>
      <p role="status" className="px-5 pb-4 text-sm text-muted empty:hidden">
        {failed
          ? "That chat could not be opened. Try again."
          : items.length === 0
            ? "No chat or person with that name."
            : null}
      </p>
    </Dialog>
  );
}
