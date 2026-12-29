import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

const NEAR_PX = 48;

/**
 * Keeps the newest message in view in a scrolling list. The list loses height when the message box grows or
 * a phone keyboard opens, and its content gains height as messages are measured, edited or get a reaction,
 * and as images load. Someone reading further up stays where they are, and so does everyone while `following`
 * is false.
 */
export const useKeepAtBottom = (
  listRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
  following: boolean,
) => {
  const followingRef = useRef(following);
  const atBottomRef = useRef(true);
  useLayoutEffect(() => {
    followingRef.current = following;
    if (!following) atBottomRef.current = false;
  }, [following]);

  useEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === "undefined") return;
    let top = list.scrollTop;
    let height = list.clientHeight;

    const handleScroll = () => {
      const gap = list.scrollHeight - list.scrollTop - list.clientHeight;
      if (gap <= NEAR_PX) atBottomRef.current = followingRef.current;
      // Only moving up means reading back. Content that grew also leaves a gap.
      else if (list.scrollTop < top) atBottomRef.current = false;
      top = list.scrollTop;
    };

    const observer = new ResizeObserver(() => {
      const lost = height - list.clientHeight;
      height = list.clientHeight;
      if (height === 0) return;
      if (atBottomRef.current) list.scrollTop = list.scrollHeight;
      else if (lost > 0) list.scrollTop += lost;
    });
    observer.observe(list);
    if (contentRef.current) observer.observe(contentRef.current);
    list.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      observer.disconnect();
      list.removeEventListener("scroll", handleScroll);
    };
  }, [contentRef, listRef]);
};
