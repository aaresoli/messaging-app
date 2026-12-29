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
import {
  joinWindow,
  useMessageWindow,
  windowMessages,
  type JumpTarget,
} from "../../lib/messageWindow";
import { useInfiniteQuery, useQueryClient } from "../../lib/query";
import { continuesGroup } from "../../lib/days";
import { useKeepAtBottom } from "../../lib/keepAtBottom";
import { fullName } from "../../lib/time";
import { useVirtualizer } from "../../lib/virtual";
import type { Chat, Message, MessagesPage, User, UsersMap } from "../../types";
import { ChatHeader } from "./ChatHeader";
import type { MessageActionHandlers } from "./MessageActions";
import { MessageBubble } from "./MessageBubble";
import { MessageComposer } from "./MessageComposer";
import { MessageGroupHead } from "./MessageGroupHead";
import { MessageRow } from "./MessageRow";
import { MessagesPlaceholder } from "../Placeholders";

// Row heights are guesses until a row is drawn, so the list keeps correcting its place for a moment.
const SETTLE_MS = 600;
const HIGHLIGHT_MS = 2500;

export function ChatPane({
  chat,
  currentUser,
  usersMap,
  onBack,
  onMessageSent,
  jump,
  onJumpEnd,
}: {
  chat: Chat;
  currentUser: User;
  usersMap: UsersMap;
  onBack: () => void;
  onMessageSent: (message: Message) => void;
  jump: JumpTarget | null;
  onJumpEnd: () => void;
}) {
  const queryClient = useQueryClient();
  const { markChatRead } = useSocketActions();
  const readMap = useChatReadMap(chat.id);
  const scrollRef = useRef<HTMLDivElement>(null);
  const olderScrollSnapshotRef = useRef<{ height: number; top: number } | null>(
    null,
  );
  const listRef = useRef<HTMLDivElement>(null);
  const currentViewRef = useRef<string | JumpTarget | null>(null);
  const followedLatestRef = useRef(true);
  const settledJumpRef = useRef<JumpTarget | null>(null);
  const [fadedJump, setFadedJump] = useState<JumpTarget | null>(null);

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

  const latestMessages = useMemo(
    () => messagesInOrder(messagesQuery.data),
    [messagesQuery.data],
  );
  const jumpWindow = useMessageWindow(chat.id, jump);
  const { messages, reachesLatest, startsInWindow } = useMemo(
    () => joinWindow(windowMessages(jumpWindow.data), latestMessages),
    [jumpWindow.data, latestMessages],
  );
  const jumpIndex = useMemo(
    () =>
      jump && jumpWindow.status === "ready"
        ? messages.findIndex((message) => message.id === jump.messageId)
        : -1,
    [jump, jumpWindow.status, messages],
  );
  const jumpShown = jumpIndex !== -1;

  const lastMessage = latestMessages[latestMessages.length - 1];
  const hasInitializedMessagesRef = useRef(latestMessages.length > 0);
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

  // Someone who sends a message wants to see it, so leave the older messages.
  const lastSeenIdRef = useRef(lastMessage?.id);
  useEffect(() => {
    if (lastSeenIdRef.current === lastMessage?.id) return;
    lastSeenIdRef.current = lastMessage?.id;
    if (lastMessage?.status === "SENDING") onJumpEnd();
  }, [lastMessage, onJumpEnd]);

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
  const view = jumpShown && jump ? jump : chat.id;

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll || messages.length === 0) return;

    // On phones the pane is hidden until a chat is opened, and a hidden pane cannot scroll.
    if (!isVisible) {
      currentViewRef.current = null;
      return;
    }

    const followedLatest = followedLatestRef.current;
    followedLatestRef.current = reachesLatest;

    if (olderScrollSnapshotRef.current) {
      const snapshot = olderScrollSnapshotRef.current;
      olderScrollSnapshotRef.current = null;
      scroll.scrollTop = scroll.scrollHeight - snapshot.height + snapshot.top;
      return;
    }

    if (currentViewRef.current !== view) {
      currentViewRef.current = view;
      // The effect below scrolls to a message that was jumped to.
      if (view === chat.id) scroll.scrollTop = scroll.scrollHeight;
      return;
    }

    // Newer messages that were only just loaded are read from the top, not skipped.
    if (!followedLatest || !reachesLatest) return;

    const distanceFromBottom =
      scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
    if (distanceFromBottom <= 240) {
      scroll.scrollTop = scroll.scrollHeight;
    }
  }, [chat.id, isVisible, messages.length, reachesLatest, view]);

  // Runs on every render, because each row that gets measured moves the message a little.
  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    const list = listRef.current;
    if (!scroll || !list || !isVisible || !jumpShown) return;
    if (settledJumpRef.current === jump) return;
    const { start, size } = virtualizer.getItemPosition(jumpIndex);
    const listTop =
      list.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop;
    scroll.scrollTop = listTop + start - Math.max(0, (scroll.clientHeight - size) / 2);
  });

  useEffect(() => {
    if (!jump || !jumpShown || !isVisible) return;
    const settle = setTimeout(() => {
      settledJumpRef.current = jump;
    }, SETTLE_MS);
    const fade = setTimeout(() => setFadedJump(jump), HIGHLIGHT_MS);
    return () => {
      clearTimeout(settle);
      clearTimeout(fade);
    };
  }, [isVisible, jump, jumpShown]);

  // The reader's own scrolling always wins.
  const releaseJump = () => {
    settledJumpRef.current = jump;
  };

  // While an old message is open, or there is more to load below, staying at the bottom would skip messages.
  useKeepAtBottom(scrollRef, listRef, reachesLatest && !jumpShown);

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
    const message = [...latestMessages].reverse().find((item) => canEdit(item, currentUser.id));
    if (message) setTarget({ mode: "edit", message });
  };

  const jumpRef = useRef<(id: string) => void>(() => undefined);
  useEffect(() => {
    jumpRef.current = (id) => {
      const scroll = scrollRef.current;
      const index = messageIndexes.get(id);
      if (!scroll || index === undefined) return;
      scroll.scrollTop = virtualizer.getItemPosition(index).start - scroll.clientHeight / 2;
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
  const hasOlder = startsInWindow ? jumpWindow.hasOlder : messagesQuery.hasNextPage;
  const loadOlderMessages = async () => {
    releaseJump();
    const scroll = scrollRef.current;
    if (scroll) {
      olderScrollSnapshotRef.current = {
        height: scroll.scrollHeight,
        top: scroll.scrollTop,
      };
    }
    try {
      await (startsInWindow ? jumpWindow.loadOlder() : messagesQuery.fetchNextPage());
    } catch {
      // The button stays, so it can be pressed again.
      olderScrollSnapshotRef.current = null;
    }
  };

  return (
    <div className="flex h-full flex-col bg-paper">
      <ChatHeader
        chat={chat}
        currentUserId={currentUser.id}
        usersMap={usersMap}
        onBack={onBack}
      />

      {jump && jumpWindow.status === "loading" && (
        <p role="status" className="border-b border-line bg-panel px-4 py-2 text-sm text-muted">
          Opening the message…
        </p>
      )}
      {jump && jumpWindow.status === "error" && (
        <div
          role="alert"
          className="flex items-center gap-4 border-b border-coral/30 bg-coral/10 px-4 py-2 text-sm text-coral"
        >
          <span className="flex-1">Could not open the message. {jumpWindow.error}</span>
          <button onClick={jumpWindow.retry} className="font-semibold underline">
            Try again
          </button>
          <button onClick={onJumpEnd} className="font-semibold underline">
            Dismiss
          </button>
        </div>
      )}

      <div
        ref={scrollRef}
        onWheel={releaseJump}
        onTouchMove={releaseJump}
        onPointerDown={releaseJump}
        onKeyDown={releaseJump}
        className="scrollbar-soft min-h-0 flex-1 overflow-y-auto px-4 py-5"
      >
        {hasOlder && (
          <button
            onClick={() => void loadOlderMessages()}
            className="mx-auto mb-4 block rounded-full border border-line bg-panel px-4 py-2 text-sm text-muted"
          >
            Load older
          </button>
        )}
        {messages.length === 0 && (
          <MessagesPlaceholder
            chatName={chat.name}
            isGroup={chat.isGroup}
            loading={messagesQuery.isLoading}
            failed={messagesQuery.isError}
            onRetry={() =>
              void queryClient.invalidateQueries({ queryKey: ["messages", chat.id] })
            }
          />
        )}
        <div
          ref={listRef}
          style={{ height: virtualizer.getTotalSize(), position: "relative" }}
        >
          {rows.map((row) => {
            const message = messages[row.index];
            const previous = messages[row.index - 1];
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
              <MessageRow
                key={row.key}
                index={row.index}
                start={row.start}
                measure={virtualizer.measureElement}
              >
                <MessageGroupHead
                  message={message}
                  previous={previous}
                  sender={chat.isGroup && !mine ? sender : undefined}
                />
                <div
                  data-continued={continuesGroup(previous, message) || undefined}
                  className={`group flex w-full gap-2 rounded-md transition-colors duration-700 ${
                    mine ? "justify-end" : "justify-start"
                  } ${row.index === jumpIndex && fadedJump !== jump ? "bg-fern-soft" : ""}`}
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
              </MessageRow>
            );
          })}
        </div>
        {!reachesLatest && jumpWindow.hasNewer && (
          <button
            onClick={() => {
              releaseJump();
              void jumpWindow.loadNewer().catch(() => undefined);
            }}
            className="mx-auto mb-12 mt-4 block rounded-full border border-line bg-panel px-4 py-2 text-sm text-muted"
          >
            Load newer
          </button>
        )}
      </div>

      {jumpShown && !(reachesLatest && virtualizer.distanceToEnd < 80) && (
        <div className="relative">
          <button
            onClick={onJumpEnd}
            className="absolute bottom-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-action px-4 py-2 text-sm font-semibold text-on-action shadow-md"
          >
            Back to latest messages
          </button>
        </div>
      )}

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
