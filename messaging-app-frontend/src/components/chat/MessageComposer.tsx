import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useSocketActions } from "../../contexts/SocketProvider";
import { apiFetch } from "../../lib/api";
import { upsertMessage, type MessagesInfiniteData } from "../../lib/messagePages";
import { createOptimisticMessage } from "../../lib/messages";
import { useMutation, useQueryClient } from "../../lib/query";
import type { Message, User } from "../../types";
import { ImageIcon, SendHorizontal, X } from "../Icons";

type PendingPayload =
  | { kind: "TEXT"; clientMessageId: string; content: string }
  | { kind: "IMAGE"; clientMessageId: string; formData: FormData };

export function MessageComposer({
  chatId,
  currentUser,
  onMessageSent,
}: {
  chatId: string;
  currentUser: User;
  onMessageSent: (message: Message) => void;
}) {
  const queryClient = useQueryClient();
  const { startTyping, stopTyping, sendTextMessage } = useSocketActions();
  const [draft, setDraft] = useState("");
  const [image, setImage] = useState<File | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [failedSend, setFailedSend] = useState<PendingPayload | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const objectUrlsRef = useRef<Map<string, string>>(new Map());

  const revokeObjectUrl = useCallback(
    (clientMessageId: string | null | undefined) => {
      if (!clientMessageId) return;
      const objectUrl = objectUrlsRef.current.get(clientMessageId);
      if (!objectUrl) return;
      URL.revokeObjectURL(objectUrl);
      objectUrlsRef.current.delete(clientMessageId);
    },
    [],
  );

  useEffect(
    () => () => {
      objectUrlsRef.current.forEach((objectUrl) =>
        URL.revokeObjectURL(objectUrl),
      );
      objectUrlsRef.current.clear();
    },
    [],
  );

  useEffect(() => {
    setSendError(null);
    setFailedSend(null);
    objectUrlsRef.current.forEach((objectUrl) =>
      URL.revokeObjectURL(objectUrl),
    );
    objectUrlsRef.current.clear();
  }, [chatId]);

  const sendMutation = useMutation({
    mutationFn: async (payload: PendingPayload): Promise<Message> => {
      if (payload.kind === "TEXT") {
        const ack = await sendTextMessage({
          chatId,
          content: payload.content,
          clientMessageId: payload.clientMessageId,
        });
        return {
          id: ack.id,
          chatId,
          senderId: currentUser.id,
          content: payload.content,
          type: "TEXT",
          status: ack.status,
          clientMessageId: payload.clientMessageId,
          createdAt: ack.createdAt,
        };
      }
      return (
        await apiFetch<{ message: Message }>(`/api/chats/${chatId}/messages`, {
          method: "POST",
          body: payload.formData,
        })
      ).message;
    },
    onSuccess: (message, payload) => {
      const clientMessageId = payload.clientMessageId;
      setSendError(null);
      setFailedSend((current) =>
        current?.clientMessageId === clientMessageId ? null : current,
      );
      revokeObjectUrl(clientMessageId);
      queryClient.setQueryData<MessagesInfiniteData>(
        ["messages", chatId],
        (old) => upsertMessage(old, message),
      );
      onMessageSent({ ...message, chatId });
    },
    onError: (error, payload) => {
      const clientMessageId = payload.clientMessageId;
      setSendError(error instanceof Error ? error.message : "Message failed");
      setFailedSend(payload);
      queryClient.setQueryData<MessagesInfiniteData>(
        ["messages", chatId],
        (old) => {
          if (!old) return old;
          return {
            ...old,
            pages: old.pages.map((page) => ({
              ...page,
              messages: page.messages.map((message) =>
                message.clientMessageId === clientMessageId
                  ? { ...message, status: "FAILED" }
                  : message,
              ),
            })),
          };
        },
      );
    },
  });

  const retryFailedSend = () => {
    if (!failedSend || sendMutation.isPending) return;
    setSendError(null);
    const failedId = failedSend.clientMessageId;
    queryClient.setQueryData<MessagesInfiniteData>(
      ["messages", chatId],
      (old) => {
        if (!old) return old;
        return {
          ...old,
          pages: old.pages.map((page) => ({
            ...page,
            messages: page.messages.map((message) =>
              message.clientMessageId === failedId
                ? { ...message, status: "SENDING" }
                : message,
            ),
          })),
        };
      },
    );
    sendMutation.mutate(failedSend);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = draft.trim();
    if ((!trimmed && !image) || sendMutation.isPending) return;

    const clientMessageId = crypto.randomUUID();
    const imageUrl = image ? URL.createObjectURL(image) : null;
    if (imageUrl) objectUrlsRef.current.set(clientMessageId, imageUrl);
    const optimistic = createOptimisticMessage({
      chatId,
      currentUser,
      clientMessageId,
      draft: trimmed,
      image,
      imageUrl,
    });

    queryClient.setQueryData<MessagesInfiniteData>(
      ["messages", chatId],
      (old) => {
        if (!old)
          return {
            pages: [{ messages: [optimistic], nextCursor: null }],
            pageParams: [null],
          };
        return upsertMessage(old, optimistic);
      },
    );

    let payload: PendingPayload;
    if (image) {
      const formData = new FormData();
      formData.append("clientMessageId", clientMessageId);
      formData.append("type", "IMAGE");
      formData.append("image", image);
      payload = { kind: "IMAGE", clientMessageId, formData };
    } else {
      payload = { kind: "TEXT", clientMessageId, content: trimmed };
    }

    setDraft("");
    setImage(null);
    if (fileRef.current) fileRef.current.value = "";
    sendMutation.mutate(payload);
    stopTyping(chatId);
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="border-t border-line bg-panel p-3"
    >
      {sendError && (
        <div className="mb-2 flex items-center justify-between gap-3 rounded-md border border-coral/30 bg-coral/10 px-3 py-2 text-sm text-coral">
          <span>{sendError}</span>
          {failedSend && (
            <button
              type="button"
              onClick={retryFailedSend}
              disabled={sendMutation.isPending}
              className="shrink-0 rounded-md bg-panel px-3 py-1 font-semibold text-ink disabled:opacity-60"
            >
              Retry
            </button>
          )}
        </div>
      )}
      {image && (
        <div className="mb-2 flex items-center justify-between rounded-md bg-paper px-3 py-2 text-sm">
          <span className="truncate">{image.name}</span>
          <button
            type="button"
            onClick={() => setImage(null)}
            className="text-muted"
          >
            <X size={16} />
          </button>
        </div>
      )}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="grid h-11 w-11 place-items-center rounded-md border border-line bg-paper text-muted transition hover:text-fern"
        >
          <ImageIcon size={20} />
        </button>
        <input
          ref={fileRef}
          hidden
          type="file"
          accept="image/*"
          onChange={(event) => setImage(event.target.files?.[0] ?? null)}
        />
        <input
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            startTyping(chatId);
          }}
          onBlur={() => stopTyping(chatId)}
          disabled={!!image}
          className="h-11 min-w-0 flex-1 rounded-md border border-line bg-paper px-4 outline-none transition focus:border-fern"
          placeholder={image ? "Ready to send image" : "Type a message"}
        />
        <button
          type="submit"
          disabled={sendMutation.isPending || (!draft.trim() && !image)}
          className="grid h-11 w-11 place-items-center rounded-md bg-ink text-panel transition hover:bg-skyline disabled:opacity-50"
        >
          <SendHorizontal size={20} />
        </button>
      </div>
    </form>
  );
}
