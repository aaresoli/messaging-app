import { apiFetch } from "./api";
import { onChatEvent } from "./chatEvents";
import { sortChats } from "./chats";
import type { QueryClient } from "./query";
import type { Chat, UsersMap } from "../types";

export type GroupMember = { userId: string; role: "OWNER" | "MEMBER" };

export type GroupState = {
  /** Null on an old group that was never named. */
  name: string | null;
  members: GroupMember[];
  users: UsersMap;
};

export type ChatSettings = { pinned?: boolean; muted?: boolean; archived?: boolean };

const CHATS_KEY = ["chats"];
const CHATS_HASH = JSON.stringify(CHATS_KEY);

// Under "chats", so everything that reloads the chats, such as reconnecting, reloads this too.
export const groupKey = (chatId: string) => [...CHATS_KEY, chatId, "members"];

/** Loads the chats again. A load already on its way may be from before the change, so it goes first. */
const reloadChats = async (queryClient: QueryClient) => {
  if (queryClient.isFetching(CHATS_HASH)) {
    await queryClient.runFetch(CHATS_HASH, () => undefined).catch(() => undefined);
  }
  await queryClient.invalidateQueries({ queryKey: CHATS_KEY });
};

const changeChats = (queryClient: QueryClient, change: (chats: Chat[]) => Chat[]) => {
  queryClient.setQueryData<Chat[]>(CHATS_KEY, (old) => old && change(old));
  if (queryClient.isFetching(CHATS_HASH)) void reloadChats(queryClient);
};

export const applyGroupState = (queryClient: QueryClient, chatId: string, group: GroupState) => {
  queryClient.setQueryData<UsersMap>(["usersMap"], (old) => ({ ...(old ?? {}), ...group.users }));
  queryClient.setQueryData<GroupState>(groupKey(chatId), group);
  changeChats(queryClient, (chats) =>
    chats.map((chat) =>
      chat.id === chatId
        ? {
            ...chat,
            name: group.name ?? chat.name,
            memberIds: group.members.map((member) => member.userId),
          }
        : chat,
    ),
  );
  // Such a group is named after its members, from each person's side. The server works that out.
  if (group.name === null) void reloadChats(queryClient);
};

onChatEvent("group:updated", ({ chatId, data }, { queryClient }) =>
  applyGroupState(queryClient, chatId, data as GroupState),
);

onChatEvent("chat:added", (_event, { queryClient }) => void reloadChats(queryClient));

onChatEvent("chat:removed", ({ chatId }, { queryClient }) => {
  changeChats(queryClient, (chats) => chats.filter((chat) => chat.id !== chatId));
  // If this person is added again, what is loaded now has a gap in it.
  void queryClient.invalidateQueries({ queryKey: ["messages", chatId] });
});

onChatEvent("chat:settings", ({ chatId, data }, { queryClient }) => {
  const { pinned, muted, archived } = data as ChatSettings;
  changeChats(queryClient, (chats) =>
    sortChats(
      chats.map((chat) =>
        chat.id === chatId ? { ...chat, ext: { ...chat.ext, pinned, muted, archived } } : chat,
      ),
    ),
  );
});

// Every change comes back as an event. Loading the chats as well covers a device with no live connection.
const change = async (
  queryClient: QueryClient,
  method: string,
  path: string,
  body?: object,
) => {
  try {
    await apiFetch<void>(`/api/chats/${path}`, { method, body });
  } finally {
    void reloadChats(queryClient);
  }
};

export const loadGroup = (chatId: string) => apiFetch<GroupState>(`/api/chats/${chatId}/members`);

export const renameGroup = (client: QueryClient, chatId: string, name: string) =>
  change(client, "PATCH", chatId, { name });

export const addGroupMembers = (client: QueryClient, chatId: string, memberIds: string[]) =>
  change(client, "POST", `${chatId}/members`, { memberIds });

export const removeGroupMember = (client: QueryClient, chatId: string, userId: string) =>
  change(client, "DELETE", `${chatId}/members/${userId}`);

export const transferGroup = (client: QueryClient, chatId: string, userId: string) =>
  change(client, "POST", `${chatId}/owner`, { userId });

export const leaveGroup = (client: QueryClient, chatId: string) =>
  change(client, "POST", `${chatId}/leave`);

export const updateChatSettings = (client: QueryClient, chatId: string, settings: ChatSettings) =>
  change(client, "PATCH", `${chatId}/settings`, settings);
