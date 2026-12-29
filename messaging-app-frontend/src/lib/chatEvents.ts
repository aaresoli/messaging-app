import type { useQueryClient } from "./query";

export type ChatEvent = { type: string; chatId: string; data: unknown };

export type ChatEventContext = {
  queryClient: ReturnType<typeof useQueryClient>;
  currentUserId: string;
};

type ChatEventHandler = (event: ChatEvent, context: ChatEventContext) => void;

const handlers = new Map<string, ChatEventHandler>();

/** Each feature registers the change it understands. */
export const onChatEvent = (type: string, handler: ChatEventHandler) => {
  handlers.set(type, handler);
  return () => {
    if (handlers.get(type) === handler) handlers.delete(type);
  };
};

// A newer server may send a change this version does not know.
export const applyChatEvent = (event: ChatEvent, context: ChatEventContext) => {
  handlers.get(event.type)?.(event, context);
};
