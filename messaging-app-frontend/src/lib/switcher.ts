import type { Chat, User } from "../types";
import { fullName } from "./time";

export type SwitcherItem =
  | { kind: "chat"; id: string; name: string; chat: Chat }
  | { kind: "person"; id: string; name: string; user: User };

const fold = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** 0 when the name starts with the words typed, 1 when a later word does, 2 when they are inside it. */
const rank = (name: string, query: string) => {
  if (name.startsWith(query)) return 0;
  if (name.includes(` ${query}`)) return 1;
  return name.includes(query) ? 2 : -1;
};

/** Chats come first, then the people there is no chat with yet. */
export const findSwitcherItems = (
  query: string,
  chats: Chat[],
  users: User[],
  currentUserId: string,
): SwitcherItem[] => {
  const alreadyChatting = new Set(
    chats.filter((chat) => !chat.isGroup).flatMap((chat) => chat.memberIds),
  );
  const items: SwitcherItem[] = [
    ...chats.map((chat) => ({ kind: "chat" as const, id: chat.id, name: chat.name, chat })),
    ...users
      .filter((user) => user.id !== currentUserId && !alreadyChatting.has(user.id))
      .map((user) => ({ kind: "person" as const, id: user.id, name: fullName(user), user })),
  ];
  const wanted = fold(query);
  if (!wanted) return items;
  return items
    .map((item) => ({ item, rank: rank(fold(item.name), wanted) }))
    .filter((match) => match.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((match) => match.item);
};
