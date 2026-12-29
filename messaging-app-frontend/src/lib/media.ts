import { useSyncExternalStore } from "react";

/** Matches Tailwind's "md": the list and the chat are side by side. */
const wide = window.matchMedia("(min-width: 48rem)");

const subscribe = (listener: () => void) => {
  wide.addEventListener("change", listener);
  return () => wide.removeEventListener("change", listener);
};

export const useIsWide = () => useSyncExternalStore(subscribe, () => wide.matches);
