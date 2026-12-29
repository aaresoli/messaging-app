import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { useSocketActions } from "../../contexts/SocketProvider";
import { apiFetch } from "../../lib/api";
import { loadDraft, saveDraft } from "../../lib/drafts";
import { useFileDrop, usePreviewUrl } from "../../lib/imageInput";
import { IMAGE_TYPES, imageProblem, pastedFiles } from "../../lib/images";
import { upsertMessage, type MessagesInfiniteData } from "../../lib/messagePages";
import { editMessage, toReplyPreview, type ComposerTarget } from "../../lib/messageActions";
import { createOptimisticMessage } from "../../lib/messages";
import { useMutation, useQueryClient } from "../../lib/query";
import type { Message, MessageExt, User } from "../../types";
import { ImageIcon, SendHorizontal, X } from "../Icons";
import { ComposerTargetBar, useComposerTarget } from "./ComposerTarget";

const MAX_LENGTH = 4000;
const SHOW_COUNT_FROM = 3800;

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
  const [draft, setDraft] = useState(() => loadDraft(currentUser.id, chatId));
  const [image, setImage] = useState<File | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const previewUrl = usePreviewUrl(image);
  const [sendError, setSendError] = useState<string | null>(null);
  const [failedSend, setFailedSend] = useState<PendingPayload | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);
  const [editError, setEditError] = useState<{ id: string; text: string } | null>(null);
  const editing = target?.mode === "edit";
  useComposerTarget(target, onTargetDone, draft, setDraft, textRef);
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

  const changeDraft = (text: string) => {
    setDraft(text);
    // An edit only borrows the box. The saved draft is what comes back after it.
    if (!editing) saveDraft(currentUser.id, chatId, text);
  };

  const attachFiles = (files: File[]) => {
    const file = files[0];
    if (!file || editing) return;
    const problem =
      files.length > 1 ? "Send one image at a time." : imageProblem(file);
    setImageError(problem);
    if (!problem) setImage(file);
  };

  const removeImage = () => {
    setImage(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const dragging = useFileDrop(attachFiles);

  // Enter sends the image, and afterwards typing goes on. On a touch screen that would open the keyboard.
  const hadImageRef = useRef(false);
  useEffect(() => {
    if (image) sendRef.current?.focus();
    else if (hadImageRef.current && window.matchMedia("(pointer: fine)").matches) {
      textRef.current?.focus();
    }
    hadImageRef.current = image !== null;
  }, [image]);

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

  const trimmed = draft.trim();
  const tooLong = trimmed.length > MAX_LENGTH;
  const canSend = editing
    ? !editMutation.isPending && trimmed !== "" && !tooLong
    : !sendMutation.isPending && (image !== null || (trimmed !== "" && !tooLong));
  // An image waiting to be sent keeps its place while a message is edited.
  const showsImage = image !== null && !editing;

  const handleSubmit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!canSend) return;
    if (editing) {
      setEditError(null);
      editMutation.mutate({ id: target.message.id, content: trimmed });
      return;
    }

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

    setImageError(null);
    if (image) {
      // Text typed before the image was added is still waiting to be sent.
      removeImage();
    } else {
      changeDraft("");
      textRef.current?.focus();
    }
    onTargetDone();
    sendMutation.mutate(payload);
    stopTyping(chatId);
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowUp" && !draft && !target) {
      event.preventDefault();
      onEditLast();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    // Enter also picks a word while composing Japanese, Chinese or Korean. Safari only shows that as 229.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    handleSubmit();
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="relative shrink-0 border-t border-line bg-panel p-3"
    >
      {dragging && (
        <div className="absolute inset-1.5 z-10 grid place-items-center rounded-lg border-2 border-dashed border-fern bg-fern-soft font-semibold">
          Drop the image to add it
        </div>
      )}
      {imageError && (
        <div
          role="alert"
          className="mb-2 flex items-center justify-between gap-3 rounded-md border border-coral/30 bg-coral/10 px-3 py-2 text-sm text-coral"
        >
          <span className="min-w-0 break-words">{imageError}</span>
          <button
            type="button"
            onClick={() => setImageError(null)}
            aria-label="Dismiss"
            className="grid h-7 w-7 shrink-0 place-items-center rounded-md"
          >
            <X size={16} />
          </button>
        </div>
      )}
      {target && (
        <ComposerTargetBar
          target={target}
          author={targetAuthor}
          error={editing && editError?.id === target.message.id ? editError.text : null}
          onCancel={onTargetDone}
        />
      )}
      {sendError && (
        <div role="alert" className="mb-2 flex items-center justify-between gap-3 rounded-md border border-coral/30 bg-coral/10 px-3 py-2 text-sm text-coral">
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
        <div className="mb-2 flex items-center gap-3 rounded-md bg-paper p-2 text-sm">
          {previewUrl && (
            <img
              src={previewUrl}
              alt="The image to send"
              className="h-16 w-16 shrink-0 rounded object-cover"
            />
          )}
          <span className="min-w-0 flex-1 truncate">{image.name}</span>
          <button
            type="button"
            onClick={removeImage}
            aria-label="Remove image"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-muted transition hover:text-ink"
          >
            <X size={16} />
          </button>
        </div>
      )}
      <div className="flex items-end gap-2">
        <button
          type="button"
          aria-label="Add an image"
          title="Add an image"
          onClick={() => fileRef.current?.click()}
          disabled={editing}
          className="grid h-[46px] w-11 shrink-0 place-items-center rounded-md border border-line bg-paper text-muted transition enabled:hover:text-fern disabled:opacity-50"
        >
          <ImageIcon size={20} />
        </button>
        <input
          ref={fileRef}
          hidden
          type="file"
          accept={IMAGE_TYPES}
          onChange={(event) => {
            attachFiles(Array.from(event.target.files ?? []));
            // Lets the same file be picked again after it is removed or sent.
            event.target.value = "";
          }}
        />
        <div
          className="field grow-text min-w-0 flex-1 rounded-md border border-line bg-paper text-base md:text-sm"
          data-value={showsImage ? "" : draft}
        >
          <textarea
            id="message-input"
            ref={textRef}
            rows={1}
            value={showsImage ? "" : draft}
            onChange={(event) => {
              changeDraft(event.target.value);
              if (!editing) startTyping(chatId);
            }}
            onKeyDown={handleKeyDown}
            onPaste={(event) => {
              const files = pastedFiles(event.clipboardData);
              if (files.length === 0) return;
              event.preventDefault();
              attachFiles(files);
            }}
            onBlur={() => stopTyping(chatId)}
            disabled={showsImage}
            enterKeyHint="send"
            aria-label="Message"
            className="scrollbar-soft w-full resize-none overflow-y-auto bg-transparent"
            placeholder={showsImage ? "Ready to send image" : "Type a message"}
          />
        </div>
        <button
          ref={sendRef}
          type="submit"
          aria-label="Send"
          title="Send"
          disabled={!canSend}
          className="grid h-[46px] w-11 shrink-0 place-items-center rounded-md bg-action text-on-action transition enabled:hover:bg-action-hover disabled:opacity-50"
        >
          <SendHorizontal size={20} />
        </button>
      </div>
      {trimmed.length >= SHOW_COUNT_FROM && !showsImage && (
        <p role="status" className={`mt-2 text-right text-xs ${tooLong ? "text-coral" : "text-muted"}`}>
          {tooLong
            ? `${trimmed.length - MAX_LENGTH} characters too long`
            : `${MAX_LENGTH - trimmed.length} characters left`}
        </p>
      )}
    </form>
  );
}
