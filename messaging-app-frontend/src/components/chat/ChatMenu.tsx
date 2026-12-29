import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { updateChatSettings, type ChatSettings } from "../../lib/groups";
import { useQueryClient } from "../../lib/query";
import type { Chat } from "../../types";
import { Archive, BellOff, MoreVertical, Pin } from "./ChatIcons";

export function ChatMenu({
  chat,
  open,
  setOpen,
}: {
  chat: Chat;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={buttonRef}
        onClick={() => setOpen(!open)}
        aria-label={`Options for ${chat.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        className="grid h-11 w-10 shrink-0 place-items-center rounded-md text-muted hover:text-ink pointer-fine:not-group-hover:not-focus-visible:not-aria-expanded:opacity-0"
      >
        <MoreVertical size={18} />
      </button>
      {open && <OpenMenu chat={chat} buttonRef={buttonRef} close={() => setOpen(false)} />}
    </>
  );
}

function OpenMenu({
  chat,
  buttonRef,
  close,
}: {
  chat: Chat;
  buttonRef: RefObject<HTMLButtonElement | null>;
  close: () => void;
}) {
  const queryClient = useQueryClient();
  const listRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const closeRef = useRef(close);

  useLayoutEffect(() => {
    const list = listRef.current;
    const button = buttonRef.current;
    if (!list || !button) return;
    // Placed against the window, because the list of chats scrolls and would cut the menu off.
    const box = button.getBoundingClientRect();
    const fitsBelow = box.bottom + list.offsetHeight <= window.innerHeight;
    list.style.top = `${fitsBelow ? box.bottom : Math.max(0, box.top - list.offsetHeight)}px`;
    list.style.right = `${window.innerWidth - box.right}px`;
    list.querySelector<HTMLElement>("button")?.focus();
    const dismiss = (event: Event) => {
      const target = event.target as Node;
      if (!list.contains(target) && !button.contains(target)) closeRef.current();
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [buttonRef]);

  const closeAndReturn = () => {
    close();
    buttonRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeAndReturn();
      return;
    }
    if (event.key === "Tab") {
      close();
      return;
    }
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>("button") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = {
      ArrowDown: (at + 1) % items.length,
      ArrowUp: (at - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[next]?.focus();
  };

  const change = (settings: ChatSettings) => {
    setError(null);
    updateChatSettings(queryClient, chat.id, settings).then(closeAndReturn, () =>
      setError("Not saved. Try again."),
    );
  };

  const { pinned = false, muted = false, archived = false } = chat.ext ?? {};
  return (
    <div
      ref={listRef}
      role="menu"
      aria-label={`Options for ${chat.name}`}
      onKeyDown={onKeyDown}
      className="fixed z-30 w-44 rounded-md border border-line bg-panel py-1 shadow-2xl"
    >
      <Item icon={<Pin />} label={pinned ? "Unpin" : "Pin"} onClick={() => change({ pinned: !pinned })} />
      <Item icon={<BellOff />} label={muted ? "Unmute" : "Mute"} onClick={() => change({ muted: !muted })} />
      <Item
        icon={<Archive />}
        label={archived ? "Unarchive" : "Archive"}
        onClick={() => change({ archived: !archived })}
      />
      {error && (
        <p role="alert" className="px-3 py-1 text-xs text-coral">
          {error}
        </p>
      )}
    </div>
  );
}

function Item({
  icon,
  label,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      role="menuitem"
      tabIndex={-1}
      onClick={onClick}
      className="flex h-11 w-full items-center gap-3 px-3 text-left text-sm hover:bg-paper focus:bg-paper focus:outline-none"
    >
      {icon}
      {label}
    </button>
  );
}
