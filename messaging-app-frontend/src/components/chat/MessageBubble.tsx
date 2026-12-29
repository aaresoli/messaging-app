import { memo } from "react";
import { getMessageStatusLabel } from "../../lib/messages";
import { formatTime } from "../../lib/time";
import type { Message, SenderSummary } from "../../types";
import { Avatar, optimizeMediaUrl } from "../Avatar";
import { LinkedText } from "./LinkedText";

export const MessageBubble = memo(function MessageBubble({
  message,
  sender,
  mine,
  readAt,
}: {
  message: Message;
  sender: SenderSummary | undefined;
  mine: boolean;
  readAt: string | undefined;
}) {
  const statusLabel = getMessageStatusLabel(message, readAt);
  return (
    <>
      {!mine && <Avatar user={sender} size="sm" />}
      <div
        className={`max-w-[82%] rounded-lg px-3 py-2 shadow-sm md:max-w-[62%] ${
          mine
            ? "bg-fern text-white"
            : "border border-line bg-panel text-ink"
        }`}
      >
        {message.type === "IMAGE" ? (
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
          {formatTime(message.createdAt)} {statusLabel}
        </span>
      </div>
    </>
  );
});
