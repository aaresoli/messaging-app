import { useEffect, type RefObject } from "react";

const NEAR_PX = 48;

/**
 * Keeps the newest message in view in the scrolling list just above this element. The list loses height
 * when the message box grows or a phone keyboard opens, and its content gains height as messages are
 * measured and images load. Someone reading further up stays where they are.
 */
export const useKeepAtBottom = (belowRef: RefObject<HTMLElement | null>) => {
  useEffect(() => {
    const list = belowRef.current?.previousElementSibling;
    if (!list || typeof ResizeObserver === "undefined") return;
    let atBottom = true;
    let top = list.scrollTop;
    let height = list.clientHeight;

    const handleScroll = () => {
      const gap = list.scrollHeight - list.scrollTop - list.clientHeight;
      if (gap <= NEAR_PX) atBottom = true;
      // Only moving up means reading back. Content that grew also leaves a gap.
      else if (list.scrollTop < top) atBottom = false;
      top = list.scrollTop;
    };

    const observer = new ResizeObserver(() => {
      const lost = height - list.clientHeight;
      height = list.clientHeight;
      if (height === 0) return;
      if (atBottom) list.scrollTop = list.scrollHeight;
      else if (lost > 0) list.scrollTop += lost;
    });
    observer.observe(list);
    if (list.lastElementChild) observer.observe(list.lastElementChild);
    list.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      observer.disconnect();
      list.removeEventListener("scroll", handleScroll);
    };
  }, [belowRef]);
};
