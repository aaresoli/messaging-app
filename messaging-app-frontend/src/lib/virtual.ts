import { useCallback, useEffect, useLayoutEffect, useState } from "react";

export type VirtualItem = {
  index: number;
  key: string | number;
  start: number;
  size: number;
};

export function useVirtualizer({
  count,
  getScrollElement,
  estimateSize,
  getItemKey,
  initialOffset = 0,
  overscan = 4,
}: {
  count: number;
  getScrollElement: () => HTMLElement | null;
  estimateSize: (index: number) => number;
  getItemKey: (index: number) => string | number;
  initialOffset?: number;
  overscan?: number;
}) {
  const [sizes, setSizes] = useState<Map<string | number, number>>(
    () => new Map(),
  );
  const [viewport, setViewport] = useState({
    scrollTop: initialOffset,
    clientHeight: 0,
  });

  useLayoutEffect(() => {
    const el = getScrollElement();
    if (!el) return;

    const sync = () => {
      setViewport((prev) =>
        prev.scrollTop === el.scrollTop && prev.clientHeight === el.clientHeight
          ? prev
          : { scrollTop: el.scrollTop, clientHeight: el.clientHeight },
      );
    };
    sync();

    el.addEventListener("scroll", sync, { passive: true });
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(sync);
      ro.observe(el);
    }
    return () => {
      el.removeEventListener("scroll", sync);
      ro?.disconnect();
    };
  }, [getScrollElement]);

  useEffect(() => {
    if (count === 0) {
      setSizes((prev) => (prev.size === 0 ? prev : new Map()));
    }
  }, [count]);

  const measureElement = useCallback(
    (el: HTMLElement | null) => {
      if (!el) return;
      const rawIdx = el.dataset.index;
      if (rawIdx === undefined) return;
      const idx = Number(rawIdx);
      if (!Number.isInteger(idx) || idx < 0 || idx >= count) return;
      const key = getItemKey(idx);
      const height = el.getBoundingClientRect().height || el.offsetHeight;
      if (height <= 0) return;
      setSizes((prev) => {
        const old = prev.get(key);
        if (old !== undefined && Math.abs(old - height) <= 0.5) return prev;
        const next = new Map(prev);
        next.set(key, height);
        return next;
      });
    },
    [count, getItemKey],
  );

  const offsets = new Array<number>(count + 1);
  offsets[0] = 0;
  for (let i = 0; i < count; i++) {
    const key = getItemKey(i);
    offsets[i + 1] = offsets[i] + (sizes.get(key) ?? estimateSize(i));
  }

  const totalSize = offsets[count];
  const getTotalSize = () => totalSize;

  const getVirtualItems = (): VirtualItem[] => {
    if (count === 0) return [];
    const height = viewport.clientHeight > 0 ? viewport.clientHeight : 600;
    const viewStart = Math.max(0, viewport.scrollTop);
    const viewEnd = viewStart + height;

    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (offsets[mid + 1] <= viewStart) lo = mid + 1;
      else hi = mid;
    }

    const startIdx = Math.max(0, lo - overscan);
    let endIdx = lo;
    while (endIdx < count - 1 && offsets[endIdx + 1] < viewEnd) {
      endIdx++;
    }
    endIdx = Math.min(count - 1, endIdx + overscan);

    const items: VirtualItem[] = [];
    for (let i = startIdx; i <= endIdx; i++) {
      items.push({
        index: i,
        key: getItemKey(i),
        start: offsets[i],
        size: offsets[i + 1] - offsets[i],
      });
    }
    return items;
  };

  return {
    getTotalSize,
    getVirtualItems,
    measureElement,
    isVisible: viewport.clientHeight > 0,
    getItemPosition: (index: number) => ({
      start: offsets[index],
      size: offsets[index + 1] - offsets[index],
    }),
    distanceToEnd: totalSize - viewport.scrollTop - viewport.clientHeight,
  };
}
