import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useSocketActions } from "../../contexts/SocketProvider";
import { apiFetch } from "../../lib/api";
import { upsertMessage, type MessagesInfiniteData } from "../../lib/messagePages";
import { editMessage, toReplyPreview, type ComposerTarget } from "../../lib/messageActions";
import { createOptimisticMessage } from "../../lib/messages";
import { useMutation, useQueryClient } from "../../lib/query";
import type { Message, MessageExt, User } from "../../types";
import { ImageIcon, SendHorizontal, X } from "../Icons";
import { ComposerTargetBar, useComposerTarget } from "./ComposerTarget";

type PendingPayload =
  | { kind: "TEXT"; clientMessageId: string; content: string; ext?: MessageExt }
  | { kind: "IMAGE"; clientMessageId: string; formData: FormData };

export function MessageComposer({
  chatId,
  currentUser,
  onMessageSent,
  target,
  targetAuthor,
  onTargetDone,
  onEditLast,
}: {
  chatId: string;
  currentUser: User;
  onMessageSent: (message: Message) => void;
  /** The message being replied to or edited. */
  target: ComposerTarget | null;
  targetAuthor: string;
  onTargetDone: () => void;
  onEditLast: () => void;
}) {
  const queryClient = useQueryClient();
  const { startTyping, stopTyping, sendTextMessage } = useSocketActions();
  const [draft, setDraft] = useState("");
  const [image, setImage] = useState<File | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [failedSend, setFailedSend] = useState<PendingPayload | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [editError, setEditError] = useState<{ id: string; text: string } | null>(null);
  const editing = target?.mode === "edit";
  useComposerTarget(target, onTargetDone, draft, setDraft, inputRef);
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
        const { id, ...ack } = await sendTextMessage({
          chatId,
          content: payload.content,
          clientMessageId: payload.clientMessageId,
          replyToId: payload.ext?.replyTo?.id,
        });
        return {
          id,
          chatId,
          senderId: currentUser.id,
          content: payload.content,
          type: "TEXT",
          ext: payload.ext,
          // A repeated send gets the message as it is now, which may be edited or deleted.
          ...ack,
          clientMessageId: payload.clientMessageId,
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

  const editMutation = useMutation({
    mutationFn: ({ id, content }: { id: string; content: string }) =>
      editMessage(queryClient, chatId, id, content),
    onSuccess: onTargetDone,
    onError: (error, { id }) =>
      setEditError({ id, text: error instanceof Error ? error.message : "Edit failed" }),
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
    if (editing) {
      if (trimmed && !editMutation.isPending) {
        setEditError(null);
        editMutation.mutate({ id: target.message.id, content: trimmed });
      }
      return;
    }
    if ((!trimmed && !image) || sendMutation.isPending) return;

    const clientMessageId = crypto.randomUUID();
    const imageUrl = image ? URL.createObjectURL(image) : null;
    if (imageUrl) objectUrlsRef.current.set(clientMessageId, imageUrl);
    const ext = target ? { replyTo: toReplyPreview(target.message) } : undefined;
    const optimistic = {
      ...createOptimisticMessage({
        chatId,
        currentUser,
        clientMessageId,
        draft: trimmed,
        image,
        imageUrl,
      }),
      ...(ext ? { ext } : {}),
    };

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
      if (target) formData.append("replyToId", target.message.id);
      formData.append("image", image);
      payload = { kind: "IMAGE", clientMessageId, formData };
    } else {
      payload = { kind: "TEXT", clientMessageId, content: trimmed, ext };
    }

    setDraft("");
    setImage(null);
    onTargetDone();
    if (fileRef.current) fileRef.current.value = "";
    sendMutation.mutate(payload);
    stopTyping(chatId);
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="border-t border-line bg-panel p-3"
    >
      {target && (
        <ComposerTargetBar
          target={target}
          author={targetAuthor}
          error={editing && editError?.id === target.message.id ? editError.text : null}
          onCancel={onTargetDone}
        />
      )}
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
          disabled={editing}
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
          ref={inputRef}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            if (!editing) startTyping(chatId);
          }}
          onKeyDown={(event) => {
            if (event.key !== "ArrowUp" || draft || target) return;
            event.preventDefault();
            onEditLast();
          }}
          onBlur={() => stopTyping(chatId)}
          disabled={!!image && !editing}
          className="h-11 min-w-0 flex-1 rounded-md border border-line bg-paper px-4 outline-none transition focus:border-fern"
          placeholder={image && !editing ? "Ready to send image" : "Type a message"}
        />
        <button
          type="submit"
          disabled={
            editing
              ? editMutation.isPending || !draft.trim()
              : sendMutation.isPending || (!draft.trim() && !image)
          }
          className="grid h-11 w-11 place-items-center rounded-md bg-ink text-panel transition hover:bg-skyline disabled:opacity-50"
        >
          <SendHorizontal size={20} />
        </button>
      </div>
    </form>
  );
}
