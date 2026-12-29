import { useEffect, useRef, type RefObject } from "react";
import { toReplyPreview, type ComposerTarget } from "../../lib/messageActions";
import { X } from "../Icons";
import { ReplyPreview } from "./ReplyPreview";

/**
 * Puts the cursor in the composer when a reply or edit starts, and lets Escape cancel it. An edit borrows
 * the text field, so what was being written comes back when the edit ends.
 */
export const useComposerTarget = (
  target: ComposerTarget | null,
  cancel: () => void,
  draft: string,
  setDraft: (draft: string) => void,
  inputRef: RefObject<HTMLInputElement | HTMLTextAreaElement | null>,
) => {
  const draftRef = useRef(draft);
  const mode = target?.mode;
  const id = target?.message.id;
  const editedContentRef = useRef("");
  useEffect(() => {
    editedContentRef.current = target?.message.content ?? "";
  });

  useEffect(() => {
    if (!id) return;
    if (mode !== "edit") {
      inputRef.current?.focus();
      return;
    }
    const unsent = draftRef.current;
    setDraft(editedContentRef.current);
    inputRef.current?.focus();
    return () => {
      // Also for an edit of another message starting now, before the next render.
      draftRef.current = unsent;
      setDraft(unsent);
    };
  }, [id, inputRef, mode, setDraft]);

  // After the effect above, which must first see what the end of the previous edit put back.
  useEffect(() => {
    draftRef.current = draft;
  });

  useEffect(() => {
    if (!id) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      cancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [cancel, id]);
};

export function ComposerTargetBar({
  target,
  author,
  error,
  onCancel,
}: {
  target: ComposerTarget;
  author: string;
  error: string | null;
  onCancel: () => void;
}) {
  const editing = target.mode === "edit";
  return (
    <div className="mb-2 flex items-center gap-3 rounded-md border-l-2 border-fern bg-paper px-3 py-2 text-xs text-muted">
      <div className="min-w-0 flex-1">
        <ReplyPreview
          replyTo={toReplyPreview(target.message)}
          author={editing ? "Edit message" : `Reply to ${author}`}
        />
        {error && (
          <span role="alert" className="block text-coral">
            {error}
          </span>
        )}
      </div>
      <button
        type="button"
        aria-label={editing ? "Cancel edit" : "Cancel reply"}
        onClick={onCancel}
        className="grid h-8 w-8 shrink-0 place-items-center text-muted"
      >
        <X size={16} />
      </button>
    </div>
  );
}
