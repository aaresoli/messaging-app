import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

const FOCUSABLE =
  "a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled)";

/**
 * A modal window. The browser's own dialog keeps the rest of the page out of reach and closes on Escape.
 * Focus starts on the element marked data-autofocus and goes back to where it was.
 */
export function Dialog({
  label,
  onClose,
  className = "",
  children,
}: {
  label: string;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement;
    const handleClose = () => onCloseRef.current();
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    dialog.addEventListener("close", handleClose);
    return () => {
      dialog.removeEventListener("close", handleClose);
      dialog.close();
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-label={label}
      onMouseDown={(event) => {
        // The dialog itself is only hit outside its content.
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const items = event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE);
        const edge = event.shiftKey ? items[0] : items[items.length - 1];
        if (document.activeElement !== edge) return;
        event.preventDefault();
        (event.shiftKey ? items[items.length - 1] : items[0]).focus();
      }}
      className={`w-[calc(100%-2rem)] max-w-md animate-appear overflow-hidden rounded-lg border border-line bg-panel p-0 text-ink shadow-2xl ${className}`}
    >
      {children}
    </dialog>
  );
}
