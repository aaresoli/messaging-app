import { useCallback, useRef, type ReactNode } from "react";

/**
 * Places one message in the list and measures it whenever its height changes: when a phone first shows the
 * chat, when the window gets narrower, and when an image loads. Otherwise messages would overlap.
 */
export function MessageRow({
  index,
  start,
  measure,
  children,
}: {
  index: number;
  start: number;
  measure: (row: HTMLElement | null) => void;
  children: ReactNode;
}) {
  const observerRef = useRef<ResizeObserver | null>(null);
  const attach = useCallback(
    (row: HTMLElement | null) => {
      observerRef.current?.disconnect();
      measure(row);
      if (!row || typeof ResizeObserver === "undefined") return;
      observerRef.current = new ResizeObserver(() => measure(row));
      observerRef.current.observe(row);
    },
    [measure],
  );
  return (
    <div
      data-index={index}
      ref={attach}
      className="absolute left-0 top-0 w-full"
      style={{ transform: `translateY(${start}px)` }}
    >
      {children}
    </div>
  );
}
