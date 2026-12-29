import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyChatEvent } from "./chatEvents";
import { extAfterMessage, isChatMuted, placeChatFirst, sortChats } from "./chats";
import { groupKey, updateChatSettings } from "./groups";
import { setCsrfToken } from "./api";
import { QueryClient } from "./query";
import type { Chat, ChatExt, Message } from "../types";

const chat = (id: string, minute: number, ext?: ChatExt): Chat => ({
  id,
  name: id,
  isGroup: true,
  lastMessageAt: `2026-01-01T00:0${minute}:00.000Z`,
  unreadCount: 0,
  memberIds: ["me", "ann"],
  lastMessage: null,
  ...(ext ? { ext } : {}),
});
const message = (id: string, senderId: string) => ({ id, senderId }) as Message;
const ids = (chats: Chat[] | undefined) => chats?.map((item) => item.id);

describe("chat order and settings", () => {
  const list = [chat("archived", 9, { archived: true }), chat("new", 8), chat("old", 1), chat("pinned", 0, { pinned: true })];

  it("sorts pinned chats first and archived ones last", () => {
    expect(ids(sortChats(list))).toEqual(["pinned", "new", "old", "archived"]);
  });

  it("puts a chat with a new message below the pinned ones", () => {
    const [pinned, fresh, old, archived] = sortChats(list);
    expect(ids(placeChatFirst([pinned, fresh, archived], old))).toEqual(["pinned", "old", "new", "archived"]);
    expect(ids(placeChatFirst([pinned, fresh], archived))).toEqual(["pinned", "new", "archived"]);
  });

  it("brings an archived chat back only for someone else's new message, and not when muted", () => {
    const archived = chat("a", 1, { archived: true, other: 1 });
    expect(extAfterMessage(archived, message("m", "ann"), "me")).toEqual({ other: 1, archived: undefined });
    expect(extAfterMessage(archived, message("m", "me"), "me")).toBe(archived.ext);
    const muted = chat("a", 1, { archived: true, muted: true });
    expect(isChatMuted(muted)).toBe(true);
    expect(extAfterMessage(muted, message("m", "ann"), "me")).toBe(muted.ext);
  });
});

describe("live group changes", () => {
  let queryClient: QueryClient;
  const receive = (type: string, chatId: string, data: unknown = null) =>
    applyChatEvent({ type, chatId, data }, { queryClient, currentUserId: "me" });
  const chats = () => queryClient.getQueryData<Chat[]>(["chats"]);

  beforeEach(() => {
    queryClient = new QueryClient();
    queryClient.setQueryData(["chats"], [chat("a", 2, { note: 1 }), chat("b", 1)]);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("updates the name, members and people", () => {
    const group = {
      name: "Renamed",
      members: [{ userId: "bob", role: "OWNER" }],
      users: { bob: { id: "bob", firstName: "Bob", lastName: "B" } },
    };
    receive("group:updated", "a", group);
    expect(chats()?.[0]).toMatchObject({ name: "Renamed", memberIds: ["bob"], ext: { note: 1 } });
    expect(queryClient.getQueryData(groupKey("a"))).toEqual(group);
    expect(queryClient.getQueryData(["usersMap"])).toHaveProperty("bob");
  });

  it("applies settings from another device without losing other fields", () => {
    receive("chat:settings", "b", { pinned: true });
    expect(ids(chats())).toEqual(["b", "a"]);
    receive("chat:settings", "a", { muted: true });
    expect(chats()?.[1].ext).toMatchObject({ note: 1, muted: true });
    receive("chat:settings", "a", {});
    expect(isChatMuted(chats()![1])).toBe(false);
  });

  it("loads the chats again if a load from before the change was on its way", async () => {
    let finish: (chats: Chat[]) => void = () => undefined;
    const load = queryClient.runFetch<Chat[]>('["chats"]', () => new Promise((resolve) => (finish = resolve)));
    receive("chat:removed", "a");
    expect(ids(chats())).toEqual(["b"]);
    expect(queryClient.getEntry('["chats"]').invalidated).toBe(false);
    finish([chat("a", 2), chat("b", 1)]);
    await load;
    await vi.waitFor(() => expect(queryClient.getEntry('["chats"]').invalidated).toBe(true));
  });

  it("loads the chats again after a change, so a device that is not live sees it", async () => {
    setCsrfToken("t");
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    await updateChatSettings(queryClient, "a", { muted: true });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/api/chats/a/settings"),
      expect.objectContaining({ method: "PATCH", body: '{"muted":true}' }),
    );
    expect(queryClient.getEntry('["chats"]').invalidated).toBe(true);
  });
});
