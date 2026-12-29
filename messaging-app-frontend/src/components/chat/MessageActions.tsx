import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { REACTION_EMOJI } from "../../lib/messageActions";
import type { Message } from "../../types";
import { Ellipsis, Pencil, Reply, Trash } from "../Icons";

export type MessageActionHandlers = {
  onReply: (message: Message) => void;
  onEdit: (message: Message) => void;
  onDelete: (message: Message) => void;
  onReact: (message: Message, emoji: string, active: boolean) => void;
  onJump: (messageId: string) => void;
};

const ITEM =
  "flex w-full items-center gap-2 rounded px-3 py-2 text-left text-sm outline-none hover:bg-paper focus:bg-paper";

/** The button beside a bubble and the menu it opens. */
export function MessageActions({
  message,
  mine,
  editable,
  reacted,
  handlers,
}: {
  message: Message;
  mine: boolean;
  editable: boolean;
  /** The emoji this user already added. */
  reacted: string[];
  handlers: MessageActionHandlers;
}) {
  // The button, while its menu is open.
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setAnchor(null), []);
  const closeAndReturn = () => {
    setAnchor(null);
    anchor?.focus({ preventScroll: true });
  };

  return (
    <>
      <button
        type="button"
        aria-label="Message actions"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
        className={`grid h-8 w-8 shrink-0 place-items-center self-center rounded-full text-muted transition hover:bg-panel hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-70 ${
          anchor ? "opacity-100" : "opacity-0"
        } ${mine ? "-order-1" : ""}`}
      >
        <Ellipsis size={18} />
      </button>
      {anchor && (
        <ActionsMenu
          anchor={anchor}
          message={message}
          mine={mine}
          editable={editable}
          reacted={reacted}
          handlers={handlers}
          close={close}
          closeAndReturn={closeAndReturn}
        />
      )}
    </>
  );
}

function ActionsMenu({
  anchor,
  message,
  mine,
  editable,
  reacted,
  handlers,
  close,
  closeAndReturn,
}: {
  anchor: HTMLElement;
  message: Message;
  mine: boolean;
  editable: boolean;
  reacted: string[];
  handlers: MessageActionHandlers;
  close: () => void;
  closeAndReturn: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [confirming, setConfirming] = useState(false);

  // Drawn on the page body: each message row is its own layer, and the rows after it would cover the menu.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const at = anchor.getBoundingClientRect();
    const { width, height } = menu.getBoundingClientRect();
    const below = at.bottom + 4;
    const top = below + height <= window.innerHeight - 8 ? below : at.top - height - 4;
    const left = mine ? at.right - width : at.left;
    menu.style.top = `${Math.max(8, top)}px`;
    menu.style.left = `${Math.max(8, Math.min(left, window.innerWidth - width - 8))}px`;
    menu.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }, [anchor, mine]);

  useEffect(() => {
    const onOutside = (event: Event) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !anchor.contains(target)) close();
    };
    const events = ["pointerdown", "wheel", "touchmove"] as const;
    for (const name of events) document.addEventListener(name, onOutside, { passive: true });
    window.addEventListener("resize", close);
    return () => {
      for (const name of events) document.removeEventListener(name, onOutside);
      window.removeEventListener("resize", close);
    };
  }, [anchor, close]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Tab") return close();
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      return closeAndReturn();
    }
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>("button") ?? [])];
    const current = items.indexOf(document.activeElement as HTMLElement);
    const emoji = REACTION_EMOJI.length;
    const next = {
      ArrowRight: current + 1,
      ArrowLeft: current - 1,
      // The emoji are one row, so up and down pass them in a single step.
      ArrowDown: current < emoji ? emoji : current + 1,
      ArrowUp: current === emoji ? 0 : current < emoji ? items.length - 1 : current - 1,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[(next + items.length) % items.length]?.focus();
  };

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label="Message actions"
      onKeyDown={onKeyDown}
      className="fixed z-50 w-60 rounded-lg border border-line bg-panel p-1 shadow-lg"
    >
      <div role="group" aria-label="React" className="mb-1 flex justify-between border-b border-line pb-1">
        {REACTION_EMOJI.map((emoji) => {
          const active = reacted.includes(emoji);
          return (
            <button
              key={emoji}
              type="button"
              role="menuitemcheckbox"
              aria-checked={active}
              aria-label={`React with ${emoji}`}
              onClick={() => {
                handlers.onReact(message, emoji, !active);
                closeAndReturn();
              }}
              className={`grid h-9 w-9 place-items-center rounded text-lg outline-none hover:bg-paper focus:ring-2 focus:ring-fern ${
                active ? "bg-fern-soft" : ""
              }`}
            >
              {emoji}
            </button>
          );
        })}
      </div>
      <button
        type="button"
        role="menuitem"
        className={ITEM}
        onClick={() => {
          close();
          handlers.onReply(message);
        }}
      >
        <Reply size={16} /> Reply
      </button>
      {editable && (
        <button
          type="button"
          role="menuitem"
          className={ITEM}
          onClick={() => {
            close();
            handlers.onEdit(message);
          }}
        >
          <Pencil size={16} /> Edit
        </button>
      )}
      {mine && (
        <button
          type="button"
          role="menuitem"
          className={`${ITEM} text-coral`}
          onClick={() => {
            if (!confirming) return setConfirming(true);
            closeAndReturn();
            handlers.onDelete(message);
          }}
        >
          <Trash size={16} /> {confirming ? "Confirm: delete for everyone" : "Delete"}
        </button>
      )}
    </div>,
    document.body,
  );
}
