import { useEffect, useState } from "react";
import type { SenderSummary } from "../types";
import { apiFetch } from "./api";

export type SearchResult = {
  id: string;
  chatId: string;
  chatName: string;
  isGroup: boolean;
  sender: SenderSummary;
  content: string;
  createdAt: string;
};

type SearchPage = { results: SearchResult[]; nextCursor: string | null };

export const MIN_SEARCH_LENGTH = 2;
export const MAX_SEARCH_LENGTH = 100;
const DEBOUNCE_MS = 300;

const CONTEXT_BEFORE = 30;
const SNIPPET_LENGTH = 160;

const isLowSurrogate = (text: string, index: number) => /[\uDC00-\uDFFF]/.test(text.charAt(index));

export type SnippetPart = { text: string; match: boolean };

/** The part of a message around the first match, split so that the matches can be marked. */
export const snippetParts = (content: string, query: string): SnippetPart[] => {
  const pattern = new RegExp(`(${query.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")})`, "iu");
  const found = Math.max(0, content.search(pattern));

  // Never cut an emoji in half.
  let start = found <= CONTEXT_BEFORE ? 0 : found - CONTEXT_BEFORE;
  if (isLowSurrogate(content, start)) start--;
  let end = Math.min(content.length, start + SNIPPET_LENGTH);
  if (isLowSurrogate(content, end)) end++;

  // Splitting on a group puts the matches at the odd positions.
  const parts = content
    .slice(start, end)
    .split(new RegExp(pattern.source, "giu"))
    .map((text, index) => ({ text, match: index % 2 === 1 }));
  if (start > 0) parts.unshift({ text: "…", match: false });
  if (end < content.length) parts.push({ text: "…", match: false });
  return parts.filter((part) => part.text !== "");
};

type Loaded = {
  query: string;
  results: SearchResult[];
  nextCursor: string | null;
  failed: boolean;
};

/** Searches once typing pauses. Text that changes again cancels the request it replaces. */
export function useMessageSearch(query: string) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // Which page to fetch next. A new object starts a request, also after a failure.
  const [request, setRequest] = useState<{ query: string; cursor: string | null }>({
    query,
    cursor: null,
  });
  const enabled = query.length >= MIN_SEARCH_LENGTH && query.length <= MAX_SEARCH_LENGTH;
  const current = loaded?.query === query ? loaded : null;

  useEffect(() => {
    if (!enabled) return;
    const cursor = request.query === query ? request.cursor : null;
    const controller = new AbortController();
    const load = async () => {
      const params = new URLSearchParams({ q: query });
      if (cursor) params.set("cursor", cursor);
      try {
        const page = await apiFetch<SearchPage>(`/api/search/messages?${params}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setLoaded((old) => ({
          query,
          results: cursor && old?.query === query ? [...old.results, ...page.results] : page.results,
          nextCursor: page.nextCursor,
          failed: false,
        }));
      } catch {
        if (controller.signal.aborted) return;
        setLoaded((old) => ({
          query,
          results: old?.query === query ? old.results : [],
          nextCursor: old?.query === query ? old.nextCursor : null,
          failed: true,
        }));
      }
    };
    // Asking for more results is a click, so it does not wait.
    const timer = setTimeout(() => void load(), cursor ? 0 : DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, query, request]);

  return {
    enabled,
    results: current?.results ?? [],
    isLoading: enabled && !current,
    isError: Boolean(current?.failed),
    hasMore: Boolean(current?.nextCursor),
    loadMore: () => setRequest({ query, cursor: current?.nextCursor ?? null }),
    retry: () => setRequest({ query, cursor: current?.nextCursor ?? null }),
  };
}
