import type { ReactNode } from "react";

export function Placeholder({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="animate-appear px-6 py-12 text-center">
      <p className="font-serif text-2xl">{title}</p>
      {children && (
        <p className="mx-auto mt-2 max-w-xs text-sm leading-6 text-muted">{children}</p>
      )}
      {action && (
        <button
          onClick={action.onClick}
          className="mt-5 h-10 rounded-md bg-fern px-4 text-sm font-semibold text-white transition hover:bg-skyline"
        >
          {action.label}
        </button>
      )}
    </div>
  );
}

export function RowsLoading({ label }: { label: string }) {
  return (
    <div role="status" className="animate-appear-late">
      <span className="sr-only">{label}</span>
      {[60, 45, 70, 50, 55].map((width) => (
        <div
          key={width}
          className="flex animate-pulse items-center gap-3 border-b border-line/70 px-4 py-3"
        >
          <span className="h-11 w-11 shrink-0 rounded-full bg-line" />
          <span className="flex-1 space-y-2.5">
            <span className="block h-3 rounded bg-line" style={{ width: `${width}%` }} />
            <span className="block h-3 w-4/5 rounded bg-line/60" />
          </span>
        </div>
      ))}
    </div>
  );
}

/** Stands in for the messages while there are none to show. */
export function MessagesPlaceholder({
  chatName,
  isGroup,
  failed,
  loading,
  onRetry,
}: {
  chatName: string;
  isGroup: boolean;
  failed: boolean;
  loading: boolean;
  onRetry: () => void;
}) {
  if (loading) {
    return (
      <div role="status" className="animate-appear-late space-y-4">
        <span className="sr-only">Loading messages</span>
        {["w-1/2", "w-2/5 ml-auto", "w-3/5", "w-1/3 ml-auto"].map((shape) => (
          <div key={shape} className={`h-14 animate-pulse rounded-lg bg-line/70 ${shape}`} />
        ))}
      </div>
    );
  }
  if (failed) {
    return (
      <Placeholder
        title="Messages did not load"
        action={{ label: "Try again", onClick: onRetry }}
      >
        Check your connection.
      </Placeholder>
    );
  }
  return (
    <Placeholder title="No messages yet">
      {isGroup ? `Be the first to write in ${chatName}.` : `Say hello to ${chatName}.`}
    </Placeholder>
  );
}
