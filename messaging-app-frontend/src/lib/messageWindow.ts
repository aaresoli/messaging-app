import { useCallback, useEffect, useRef, useState } from "react";
import type { Message, MessagesPage, UsersMap } from "../types";
import { apiFetch } from "./api";
import { messagesInOrder, type MessagesInfiniteData } from "./messagePages";
import { useQuery, useQueryClient } from "./query";

/** A message to open a chat at. Each click makes a new one, so the same message can be opened again. */
export type JumpTarget = { chatId: string; messageId: string };

type MessageWindowPage = MessagesPage & { newerCursor: string | null };

/** Pages from the middle of a chat, newest page first like the normal list. */
export type MessageWindowData = {
  pages: MessageWindowPage[];
  pageParams: unknown[];
};

/**
 * The window has its own cache entry because the normal one must always run up to the newest message.
 * Whatever changes a message that already exists has to update both.
 */
export const messageWindowKey = (chatId: string) => ["messageWindow", chatId] as const;

export type JoinedMessages = {
  messages: Message[];
  /** True once the list runs up to the newest message, so a live message belongs at its end. */
  reachesLatest: boolean;
  /** True when the oldest message shown comes from the window. */
  startsInWindow: boolean;
};

/**
 * Both lists are unbroken stretches of the same chat. When they share a message they make one longer
 * stretch. Until then there is a gap between them, and only the window is shown.
 */
export const joinWindow = (window: Message[], latest: Message[]): JoinedMessages => {
  if (window.length === 0) {
    return { messages: latest, reachesLatest: true, startsInWindow: false };
  }
  const latestIds = new Set(latest.map((message) => message.id));
  const shared = window.findIndex((message) => latestIds.has(message.id));
  if (shared === -1) return { messages: window, reachesLatest: false, startsInWindow: true };
  return {
    messages: shared === 0 ? latest : [...window.slice(0, shared), ...latest],
    reachesLatest: true,
    startsInWindow: shared > 0,
  };
};

const NO_MESSAGES: Message[] = [];

type LoadState = { jump: JumpTarget; attempt: number; status: "ready" | "error"; message?: string };

export function useMessageWindow(chatId: string, jump: JumpTarget | null) {
  const queryClient = useQueryClient();
  const [loaded, setLoaded] = useState<LoadState | null>(null);
  const [attempt, setAttempt] = useState(0);
  const jumpRef = useRef(jump);
  const busyRef = useRef(false);

  const { data } = useQuery<MessageWindowData>({
    queryKey: messageWindowKey(chatId),
    queryFn: () => ({ pages: [], pageParams: [] }),
    enabled: false,
  });

  const fetchPage = useCallback(
    async (query: string, signal?: AbortSignal) => {
      const page = await apiFetch<MessageWindowPage>(
        `/api/chats/${chatId}/messages?limit=30&${query}`,
        { signal },
      );
      if (page.senders) {
        queryClient.setQueryData<UsersMap>(["usersMap"], (old) => ({
          ...page.senders,
          ...(old ?? {}),
        }));
      }
      return page;
    },
    [chatId, queryClient],
  );

  useEffect(() => {
    jumpRef.current = jump;
    if (!jump) return;
    const shown = messagesInOrder(
      queryClient.getQueryData<MessagesInfiniteData>(["messages", chatId]),
    );
    if (shown.some((message) => message.id === jump.messageId)) {
      queryClient.setQueryData<MessageWindowData>(messageWindowKey(chatId), {
        pages: [],
        pageParams: [],
      });
      setLoaded({ jump, attempt, status: "ready" });
      return;
    }

    const controller = new AbortController();
    fetchPage(`around=${encodeURIComponent(jump.messageId)}`, controller.signal).then(
      (page) => {
        if (controller.signal.aborted) return;
        queryClient.setQueryData<MessageWindowData>(messageWindowKey(chatId), {
          pages: [page],
          pageParams: [null],
        });
        setLoaded({ jump, attempt, status: "ready" });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setLoaded({
          jump,
          attempt,
          status: "error",
          message: error instanceof Error ? error.message : "Request failed",
        });
      },
    );
    return () => controller.abort();
  }, [attempt, chatId, fetchPage, jump, queryClient]);

  const status = !jump
    ? "idle"
    : loaded?.jump === jump && loaded.attempt === attempt
      ? loaded.status
      : "loading";
  const pages = status === "ready" ? data?.pages : undefined;
  const newest = pages?.[0];
  const oldest = pages?.[pages.length - 1];

  const extend = async (cursor: string | null | undefined, direction: "older" | "newer") => {
    if (!cursor || busyRef.current) return;
    const startedFor = jump;
    busyRef.current = true;
    try {
      const page =
        direction === "newer"
          ? await fetchPage(`after=${encodeURIComponent(cursor)}`)
          : {
              ...(await fetchPage(`cursor=${encodeURIComponent(cursor)}`)),
              newerCursor: null,
            };
      if (jumpRef.current !== startedFor) return;
      queryClient.setQueryData<MessageWindowData>(messageWindowKey(chatId), (old) => {
        if (!old) return old;
        return direction === "newer"
          ? { pages: [page, ...old.pages], pageParams: [cursor, ...old.pageParams] }
          : { pages: [...old.pages, page], pageParams: [...old.pageParams, cursor] };
      });
    } finally {
      busyRef.current = false;
    }
  };

  return {
    status,
    error: status === "error" ? loaded?.message : undefined,
    data: pages && pages.length > 0 ? data : undefined,
    hasOlder: Boolean(oldest?.nextCursor),
    hasNewer: Boolean(newest?.newerCursor),
    loadOlder: () => extend(oldest?.nextCursor, "older"),
    loadNewer: () => extend(newest?.newerCursor, "newer"),
    retry: () => setAttempt((value) => value + 1),
  };
}

export const windowMessages = (data: MessageWindowData | undefined) =>
  data ? messagesInOrder(data) : NO_MESSAGES;
