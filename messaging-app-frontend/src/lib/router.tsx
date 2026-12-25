import {
  useCallback,
  useEffect,
  useSyncExternalStore,
  type AnchorHTMLAttributes,
  type MouseEvent,
} from "react";

const listeners = new Set<() => void>();
let listenerAttached = false;

const notify = () => {
  for (const listener of listeners) listener();
};

const ensurePopstate = () => {
  if (listenerAttached || typeof window === "undefined") return;
  listenerAttached = true;
  window.addEventListener("popstate", notify);
};

const subscribe = (listener: () => void) => {
  ensurePopstate();
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const getSnapshot = () =>
  typeof window === "undefined" ? "/" : window.location.pathname;

export const navigate = (to: string, options?: { replace?: boolean }) => {
  if (typeof window === "undefined") return;
  if (window.location.pathname === to) return;
  if (options?.replace) {
    window.history.replaceState(null, "", to);
  } else {
    window.history.pushState(null, "", to);
  }
  notify();
};

export const usePathname = () => useSyncExternalStore(subscribe, getSnapshot, () => "/");

export const useNavigate = () =>
  useCallback((to: string, options?: { replace?: boolean }) => {
    navigate(to, options);
  }, []);

export function Navigate({
  to,
  replace = false,
}: {
  to: string;
  replace?: boolean;
}) {
  useEffect(() => {
    navigate(to, { replace });
  }, [replace, to]);
  return null;
}

export function Link({
  to,
  onClick,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    navigate(to);
  };

  return <a href={to} onClick={handleClick} {...rest} />;
}
