import { useEffect, useRef, useState } from "react";
import { isChatMuted, previewText } from "../../lib/chats";
import { findIncoming } from "../../lib/incoming";
import { notificationsOn, showNotification } from "../../lib/notifications";
import { fullName } from "../../lib/time";
import type { Chat, Message, UsersMap } from "../../types";

/**
 * Tells the reader about new messages: spoken for the open chat, a desktop notification for the rest, and
 * the unread total in the tab title. Shows nothing on the page itself.
 */
export function MessageAlerts({
  chats,
  usersMap,
  currentUserId,
  openChatId,
  onOpenChat,
}: {
  chats: Chat[] | undefined;
  usersMap: UsersMap;
  currentUserId: string;
  /** The chat on screen, or null when a phone shows the list. */
  openChatId: string | null;
  onOpenChat: (chatId: string) => void;
}) {
  const seenRef = useRef<Chat[] | undefined>(undefined);
  const [spoken, setSpoken] = useState<{ id: string; text: string } | null>(null);
  // The open chat counts as read even behind another tab, so what arrives there is counted here.
  const [missed, setMissed] = useState(0);

  useEffect(() => {
    if (!chats) return;
    const incoming = findIncoming(seenRef.current, chats, currentUserId);
    seenRef.current = chats;

    const senderName = (message: Message) => {
      const sender = message.sender ?? usersMap[message.senderId];
      return sender ? fullName(sender) : "Someone";
    };

    for (const { chat, message } of incoming) {
      const isOpen = chat.id === openChatId;
      const text = previewText(message).slice(0, 200);
      if (isOpen) {
        setSpoken({ id: message.id, text: `${senderName(message)}: ${text}` });
        if (document.hidden) setMissed((count) => count + 1);
      }
      if ((isOpen && !document.hidden) || isChatMuted(chat) || !notificationsOn()) continue;
      showNotification(chat.name, chat.isGroup ? `${senderName(message)}: ${text}` : text, {
        tag: chat.id,
        onClick: () => onOpenChat(chat.id),
      });
    }
  }, [chats, currentUserId, onOpenChat, openChatId, usersMap]);

  useEffect(() => {
    const handleVisible = () => {
      if (!document.hidden) setMissed(0);
    };
    document.addEventListener("visibilitychange", handleVisible);
    return () => document.removeEventListener("visibilitychange", handleVisible);
  }, []);

  const unread =
    missed +
    (chats ?? []).reduce(
      (total, chat) => (chat.id === openChatId ? total : total + chat.unreadCount),
      0,
    );
  useEffect(() => {
    document.title = unread > 0 ? `(${unread}) Relay` : "Relay";
  }, [unread]);

  return (
    <div aria-live="polite" className="sr-only">
      {/* A new element each time, so the same words twice are spoken twice. */}
      {spoken && <p key={spoken.id}>{spoken.text}</p>}
    </div>
  );
}
