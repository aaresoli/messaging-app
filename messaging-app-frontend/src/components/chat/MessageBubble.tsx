import { memo } from "react";
import { canAct, canEdit } from "../../lib/messageActions";
import { getMessageStatusLabel } from "../../lib/messages";
import { formatTime } from "../../lib/time";
import type { Message, SenderSummary } from "../../types";
import { Avatar, optimizeMediaUrl } from "../Avatar";
import { LinkedText } from "./LinkedText";
import { MessageActions, type MessageActionHandlers } from "./MessageActions";
import { ReplyPreview } from "./ReplyPreview";

export const MessageBubble = memo(function MessageBubble({
  message,
  sender,
  mine,
  readAt,
  currentUserId,
  replyAuthor,
  replyLoaded,
  highlighted,
  handlers,
}: {
  message: Message;
  sender: SenderSummary | undefined;
  mine: boolean;
  readAt: string | undefined;
  currentUserId: string;
  replyAuthor: string;
  /** Whether the message this one replies to is on the page, so a click can go to it. */
  replyLoaded: boolean;
  highlighted: boolean;
  handlers: MessageActionHandlers;
}) {
  const statusLabel = getMessageStatusLabel(message, readAt);
  const { deleted, edited, replyTo, reactions = [] } = message.ext ?? {};
  const actionable = canAct(message);
  const reacted = reactions
    .filter((reaction) => reaction.userIds.includes(currentUserId))
    .map((reaction) => reaction.emoji);
  const quoteClass = `mb-1 block w-full rounded border-l-2 px-2 py-1 text-left text-xs ${
    mine ? "border-white/60 bg-white/15" : "border-fern bg-paper"
  }`;

  return (
    <>
      {!mine && <Avatar user={sender} size="sm" />}
      <div
        className={`flex min-w-0 max-w-[82%] flex-col md:max-w-[62%] ${mine ? "items-end" : "items-start"}`}
      >
        <div
          data-message-id={message.id}
          className={`max-w-full rounded-lg px-3 py-2 shadow-sm ${
            mine
              ? "bg-fern text-white"
              : "border border-line bg-panel text-ink"
          } ${highlighted ? "outline-2 outline-offset-2 outline-coral" : ""}`}
        >
          {replyTo &&
            (replyLoaded ? (
              <button
                type="button"
                title="Go to the original message"
                onClick={() => handlers.onJump(replyTo.id)}
                className={quoteClass}
              >
                <ReplyPreview replyTo={replyTo} author={replyAuthor} />
              </button>
            ) : (
              <div className={quoteClass}>
                <ReplyPreview replyTo={replyTo} author={replyAuthor} />
              </div>
            ))}
          {deleted ? (
            <p className="text-sm italic leading-6 opacity-70">Message deleted</p>
          ) : message.type === "IMAGE" ? (
            <img
              src={optimizeMediaUrl(message.media?.url ?? message.content, 640)}
              alt="Message attachment"
              loading="lazy"
              decoding="async"
              className="max-h-80 rounded-md object-cover"
            />
          ) : (
            <p className="whitespace-pre-wrap break-words text-sm leading-6">
              <LinkedText text={message.content} />
            </p>
          )}
          <span
            className={`mt-1 block text-right text-[11px] ${
              mine ? "text-white/70" : "text-muted"
            }`}
          >
            {edited && "edited "}
            {formatTime(message.createdAt)} {statusLabel}
          </span>
        </div>
        {actionable && reactions.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {reactions.map(({ emoji, userIds }) => {
              const own = reacted.includes(emoji);
              return (
                <button
                  key={emoji}
                  type="button"
                  aria-pressed={own}
                  aria-label={`${emoji} ${userIds.length}${own ? ", including you" : ""}`}
                  onClick={() => handlers.onReact(message, emoji, !own)}
                  className={`rounded-full border px-2 py-0.5 text-xs ${
                    own
                      ? "border-fern bg-fern-soft font-semibold text-fern"
                      : "border-line bg-panel text-muted"
                  }`}
                >
                  {emoji} {userIds.length}
                </button>
              );
            })}
          </div>
        )}
      </div>
      {actionable && (
        <MessageActions
          message={message}
          mine={mine}
          editable={canEdit(message, currentUserId)}
          reacted={reacted}
          handlers={handlers}
        />
      )}
    </>
  );
});
