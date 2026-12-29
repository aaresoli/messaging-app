import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useChatReadMap, useSocketActions } from "../../contexts/SocketProvider";
import { apiFetch } from "../../lib/api";
import {
  canEdit,
  deleteMessage,
  setReaction,
  type ComposerTarget,
} from "../../lib/messageActions";
import { mergeNewestPage, messagesInOrder } from "../../lib/messagePages";
import { useInfiniteQuery, useQueryClient } from "../../lib/query";
import { fullName } from "../../lib/time";
import { useVirtualizer } from "../../lib/virtual";
import type { Chat, Message, MessagesPage, User, UsersMap } from "../../types";
import { ChatHeader } from "./ChatHeader";
import type { MessageActionHandlers } from "./MessageActions";
import { MessageBubble } from "./MessageBubble";
import { MessageComposer } from "./MessageComposer";

export function ChatPane({
  chat,
  currentUser,
  usersMap,
  onBack,
  onMessageSent,
}: {
  chat: Chat;
  currentUser: User;
  usersMap: UsersMap;
  onBack: () => void;
  onMessageSent: (message: Message) => void;
}) {
  const queryClient = useQueryClient();
  const { markChatRead } = useSocketActions();
  const readMap = useChatReadMap(chat.id);
  const scrollRef = useRef<HTMLDivElement>(null);
  const olderScrollSnapshotRef = useRef<{ height: number; top: number } | null>(
    null,
  );
  const currentChatRef = useRef<string | null>(null);

  const messagesQuery = useInfiniteQuery({
    queryKey: ["messages", chat.id],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const cursor = pageParam
        ? `&cursor=${encodeURIComponent(pageParam)}`
        : "";
      const page = await apiFetch<MessagesPage>(
        `/api/chats/${chat.id}/messages?limit=30${cursor}`,
      );
      if (page.senders) {
        queryClient.setQueryData<UsersMap>(["usersMap"], (old) => ({
          ...(old ?? {}),
          ...page.senders,
        }));
      }
      return page;
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    mergeFresh: mergeNewestPage,
  });

  const messages = useMemo(
    () => messagesInOrder(messagesQuery.data),
    [messagesQuery.data],
  );

  const lastMessage = messages[messages.length - 1];
  const hasInitializedMessagesRef = useRef(messages.length > 0);
  const lastMarkedMsgRef = useRef<string | null>(lastMessage?.id ?? null);

  useEffect(() => {
    if (!lastMessage) return;
    if (!hasInitializedMessagesRef.current) {
      hasInitializedMessagesRef.current = true;
      lastMarkedMsgRef.current = lastMessage.id;
      return;
    }
    if (
      lastMessage.senderId !== currentUser.id &&
      lastMarkedMsgRef.current !== lastMessage.id
    ) {
      lastMarkedMsgRef.current = lastMessage.id;
      markChatRead(chat.id);
    }
  }, [chat.id, currentUser.id, lastMessage, markChatRead]);

  const latestOtherRead = useMemo(() => {
    let bestIso: string | undefined;
    let bestMs = 0;
    for (const [uid, iso] of Object.entries(readMap)) {
      if (uid === currentUser.id) continue;
      const ms = Date.parse(iso);
      if (!Number.isNaN(ms) && ms > bestMs) {
        bestMs = ms;
        bestIso = iso;
      }
    }
    return { iso: bestIso, ms: bestMs };
  }, [currentUser.id, readMap]);

  const getScrollElement = useCallback(() => scrollRef.current, []);
  const estimateSize = useCallback(() => 78, []);
  const getItemKey = useCallback(
    (index: number) =>
      messages[index]?.clientMessageId || messages[index]?.id || index,
    [messages],
  );

  const [initialOffset] = useState(() => messages.length * 78);

  const virtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement,
    estimateSize,
    getItemKey,
    initialOffset,
    overscan: 4,
  });
  const { isVisible } = virtualizer;

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll || messages.length === 0) return;

    // On phones the pane is hidden until a chat is opened, and a hidden pane cannot scroll.
    if (!isVisible) {
      currentChatRef.current = null;
      return;
    }

    if (olderScrollSnapshotRef.current) {
      const snapshot = olderScrollSnapshotRef.current;
      olderScrollSnapshotRef.current = null;
      scroll.scrollTop = scroll.scrollHeight - snapshot.height + snapshot.top;
      return;
    }

    if (currentChatRef.current !== chat.id) {
      currentChatRef.current = chat.id;
      scroll.scrollTop = scroll.scrollHeight;
      return;
    }

    const distanceFromBottom =
      scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
    if (distanceFromBottom <= 240) {
      scroll.scrollTop = scroll.scrollHeight;
    }
  }, [chat.id, isVisible, messages.length]);

  // An edit, a reaction or the reply bar can push the newest message out of sight. Follow it, but only
  // for someone who was already at the bottom.
  const bottomRef = useRef({ max: 0, atBottom: false });
  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll || !isVisible) return;
    const max = scroll.scrollHeight - scroll.clientHeight;
    if (bottomRef.current.atBottom && max > bottomRef.current.max) scroll.scrollTop = max;
    bottomRef.current = { max, atBottom: max - scroll.scrollTop <= 4 };
  });

  const [target, setTarget] = useState<ComposerTarget | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const messageIndexes = useMemo(
    () => new Map(messages.map((message, index) => [message.id, index])),
    [messages],
  );
  const getMessage = (id: string): Message | undefined => messages[messageIndexes.get(id) ?? -1];
  const authorName = (userId: string) =>
    userId === currentUser.id ? "You" : usersMap[userId] ? fullName(usersMap[userId]) : "Someone";

  // Shows the message as it is now. If someone deletes it meanwhile, there is nothing left to edit.
  const liveTarget = target && {
    ...target,
    message: getMessage(target.message.id) ?? target.message,
  };
  const composerTarget =
    liveTarget?.mode === "edit" && liveTarget.message.ext?.deleted ? null : liveTarget;
  const clearTarget = useCallback(() => setTarget(null), []);

  const editLast = () => {
    const message = [...messages].reverse().find((item) => canEdit(item, currentUser.id));
    if (message) setTarget({ mode: "edit", message });
  };

  const jumpRef = useRef<(id: string) => void>(() => undefined);
  useEffect(() => {
    jumpRef.current = (id) => {
      const scroll = scrollRef.current;
      const index = messageIndexes.get(id);
      if (!scroll || index === undefined) return;
      scroll.scrollTop = virtualizer.getItemOffset(index) - scroll.clientHeight / 2;
      setHighlightedId(id);
      // Rows that were never on screen have a guessed height, so aim again once they are measured.
      let tries = 5;
      const aim = () => {
        scroll.querySelector(`[data-message-id="${id}"]`)?.scrollIntoView({ block: "center" });
        if (--tries > 0) requestAnimationFrame(aim);
      };
      requestAnimationFrame(aim);
    };
  });
  useEffect(() => {
    if (!highlightedId) return;
    const timer = setTimeout(() => setHighlightedId(null), 1600);
    return () => clearTimeout(timer);
  }, [highlightedId]);

  const handlers = useMemo<MessageActionHandlers>(() => {
    const run = (action: Promise<void>) => {
      setActionError(null);
      action.catch((error: unknown) =>
        setActionError(error instanceof Error ? error.message : "Something went wrong"),
      );
    };
    return {
      onReply: (message) => setTarget({ mode: "reply", message }),
      onEdit: (message) => setTarget({ mode: "edit", message }),
      onDelete: (message) => run(deleteMessage(queryClient, chat.id, message.id)),
      onReact: (message, emoji, active) =>
        run(setReaction(queryClient, chat.id, message.id, emoji, active)),
      onJump: (id) => jumpRef.current(id),
    };
  }, [chat.id, queryClient]);

  const rows = virtualizer.getVirtualItems();
  const loadOlderMessages = async () => {
    const scroll = scrollRef.current;
    if (scroll) {
      olderScrollSnapshotRef.current = {
        height: scroll.scrollHeight,
        top: scroll.scrollTop,
      };
    }
    await messagesQuery.fetchNextPage();
  };

  return (
    <div className="flex h-full flex-col bg-paper">
      <ChatHeader
        chat={chat}
        currentUserId={currentUser.id}
        usersMap={usersMap}
        onBack={onBack}
      />

      <div
        ref={scrollRef}
        className="scrollbar-soft min-h-0 flex-1 overflow-y-auto px-4 py-5"
      >
        {messagesQuery.hasNextPage && (
          <button
            onClick={() => void loadOlderMessages()}
            className="mx-auto mb-4 block rounded-full border border-line bg-panel px-4 py-2 text-sm text-muted"
          >
            Load older
          </button>
        )}
        <div
          style={{ height: virtualizer.getTotalSize(), position: "relative" }}
        >
          {rows.map((row) => {
            const message = messages[row.index];
            const mine = message.senderId === currentUser.id;
            const replyTo = message.ext?.replyTo;
            const sender =
              message.sender ?? usersMap[message.senderId] ?? undefined;
            const readAt =
              mine &&
              latestOtherRead.iso &&
              latestOtherRead.ms >= Date.parse(message.createdAt)
                ? latestOtherRead.iso
                : undefined;

            return (
              <div
                key={row.key}
                data-index={row.index}
                ref={virtualizer.measureElement}
                className={`group absolute left-0 top-0 flex w-full gap-2 py-1 ${
                  mine ? "justify-end" : "justify-start"
                }`}
                style={{ transform: `translateY(${row.start}px)` }}
              >
                <MessageBubble
                  message={message}
                  sender={sender}
                  mine={mine}
                  readAt={readAt}
                  currentUserId={currentUser.id}
                  replyAuthor={replyTo ? authorName(replyTo.senderId) : ""}
                  replyLoaded={Boolean(replyTo && messageIndexes.has(replyTo.id))}
                  highlighted={highlightedId === message.id}
                  handlers={handlers}
                />
              </div>
            );
          })}
        </div>
      </div>

      {actionError && (
        <p role="alert" className="border-t border-line bg-panel px-4 py-2 text-sm text-coral">
          {actionError}
        </p>
      )}
      <MessageComposer
        chatId={chat.id}
        currentUser={currentUser}
        onMessageSent={onMessageSent}
        target={composerTarget}
        targetAuthor={composerTarget ? authorName(composerTarget.message.senderId) : ""}
        onTargetDone={clearTarget}
        onEditLast={editLast}
      />
    </div>
  );
}
