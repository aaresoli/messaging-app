import type { Message, MessagesPage } from "../types";

/** The first page holds the newest messages, and each page after it is older. */
export type MessagesInfiniteData = {
  pages: MessagesPage[];
  pageParams: unknown[];
};

export const messagesInOrder = (data: MessagesInfiniteData | undefined): Message[] =>
  data ? [...data.pages].reverse().flatMap((page) => page.messages) : [];

/**
 * The copy to keep when two of the same message meet. The packed live events leave `ext` out, and a page
 * that was already on its way may be older than a change that has since arrived.
 */
const newerCopy = (current: Message | undefined, incoming: Message): Message => {
  if (!current?.ext) return incoming;
  if (!incoming.ext) {
    return current.ext.revision ? current : { ...incoming, ext: current.ext };
  }
  return (current.ext.revision ?? 0) > (incoming.ext.revision ?? 0) ? current : incoming;
};

/** Replaces the copy of a message that is already shown, or adds it as the newest. */
export const upsertMessage = (
  data: MessagesInfiniteData | undefined,
  message: Message,
): MessagesInfiniteData | undefined => {
  if (!data) return data;
  const isSame = (item: Message) =>
    item.id === message.id ||
    Boolean(message.clientMessageId && item.clientMessageId === message.clientMessageId);

  const pageIndex = data.pages.findIndex((page) => page.messages.some(isSame));
  if (pageIndex !== -1) {
    return {
      ...data,
      pages: data.pages.map((page, index) =>
        index === pageIndex
          ? { ...page, messages: page.messages.map((item) => (isSame(item) ? newerCopy(item, message) : item)) }
          : page,
      ),
    };
  }

  const [newest = { messages: [], nextCursor: null }, ...older] = data.pages;
  return {
    ...data,
    pages: [{ ...newest, messages: [...newest.messages, message] }, ...older],
  };
};

const isUnsent = (message: Message) =>
  message.status === "SENDING" || message.status === "FAILED";

/**
 * Brings the messages on screen up to date with the newest page from the server. Older pages already
 * loaded stay, and so does anything the server does not have yet: a message still being sent, one that
 * failed, or one that arrived while the page was on its way.
 */
export const mergeNewestPage = (
  current: MessagesInfiniteData,
  fresh: MessagesInfiniteData,
): MessagesInfiniteData => {
  const page = fresh.pages[0];
  if (!page) return current;
  const shown = messagesInOrder(current);
  const shownById = new Map(shown.map((message) => [message.id, message]));
  const fetched = page.messages.map((message) => newerCopy(shownById.get(message.id), message));
  const ids = new Set(fetched.map((message) => message.id));
  const clientIds = new Set(fetched.map((message) => message.clientMessageId).filter(Boolean));
  const isFetched = (message: Message) =>
    ids.has(message.id) || Boolean(message.clientMessageId && clientIds.has(message.clientMessageId));

  const first = fetched[0]?.createdAt ?? "";
  const last = fetched[fetched.length - 1]?.createdAt ?? "";
  const newer = shown.filter(
    (message) => !isFetched(message) && (isUnsent(message) || message.createdAt > last),
  );

  // Too much was missed for the two to meet, so start again from the newest page.
  if (!shown.some((message) => ids.has(message.id))) {
    return {
      pages: [{ ...page, messages: [...fetched, ...newer] }],
      pageParams: fresh.pageParams,
    };
  }

  const [newest, ...olderPages] = current.pages;
  const older = newest.messages.filter(
    (message) => !isFetched(message) && !isUnsent(message) && message.createdAt <= first,
  );
  return {
    pages: [
      {
        ...page,
        messages: [...older, ...fetched, ...newer],
        nextCursor: older.length > 0 || olderPages.length > 0 ? newest.nextCursor : page.nextCursor,
      },
      ...olderPages,
    ],
    pageParams: current.pageParams,
  };
};
