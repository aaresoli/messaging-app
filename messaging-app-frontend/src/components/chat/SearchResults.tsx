import { MAX_SEARCH_LENGTH, snippetParts, useMessageSearch } from "../../lib/messageSearch";
import type { JumpTarget } from "../../lib/messageWindow";
import { formatRelative, fullName } from "../../lib/time";

export function SearchResults({
  query,
  currentUserId,
  onOpen,
}: {
  query: string;
  currentUserId: string;
  onOpen: (target: JumpTarget) => void;
}) {
  const search = useMessageSearch(query);
  const tooLong = query.length > MAX_SEARCH_LENGTH;
  if (!search.enabled && !tooLong) return null;

  return (
    <section aria-label="Messages">
      <h2 className="border-b border-line/70 px-4 pb-2 pt-4 text-xs font-semibold text-muted">
        Messages
      </h2>
      {tooLong && (
        <p role="status" className="px-4 py-4 text-sm text-muted">
          Search with {MAX_SEARCH_LENGTH} characters or fewer.
        </p>
      )}
      {search.isLoading && (
        <p role="status" className="px-4 py-4 text-sm text-muted">
          Searching messages…
        </p>
      )}
      {search.enabled && !search.isLoading && !search.isError && search.results.length === 0 && (
        <p role="status" className="px-4 py-4 text-sm text-muted">
          No messages found.
        </p>
      )}
      {search.results.map((result) => (
        <button
          key={result.id}
          onClick={() => onOpen({ chatId: result.chatId, messageId: result.id })}
          className="block w-full border-b border-line/70 px-4 py-3 text-left transition hover:bg-paper"
        >
          <span className="flex items-center justify-between gap-3">
            <span className="truncate text-sm font-semibold">{result.chatName}</span>
            <time dateTime={result.createdAt} className="shrink-0 text-xs text-muted">
              {formatRelative(result.createdAt)}
            </time>
          </span>
          <span className="mt-1 line-clamp-2 break-words text-sm text-muted">
            {result.sender.id === currentUserId ? "You" : fullName(result.sender)}:{" "}
            {snippetParts(result.content, query).map((part, index) =>
              part.match ? (
                <mark key={index} className="rounded-sm bg-fern-soft font-semibold text-ink">
                  {part.text}
                </mark>
              ) : (
                part.text
              ),
            )}
          </span>
        </button>
      ))}
      {search.isError && (
        <div role="alert" className="flex items-center justify-between gap-3 px-4 py-4 text-sm text-coral">
          <span>Could not search messages.</span>
          <button onClick={search.retry} className="shrink-0 font-semibold underline">
            Try again
          </button>
        </div>
      )}
      {search.hasMore && !search.isError && (
        <button
          onClick={search.loadMore}
          className="w-full px-4 py-3 text-sm font-semibold text-fern hover:bg-paper"
        >
          Show more messages
        </button>
      )}
    </section>
  );
}
