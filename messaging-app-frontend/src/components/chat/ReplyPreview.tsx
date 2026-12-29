import type { MessageExt } from "../../types";

export type ReplyTo = NonNullable<MessageExt["replyTo"]>;

/** Two lines at most: who wrote it, and the start of what they wrote. */
export function ReplyPreview({ replyTo, author }: { replyTo: ReplyTo; author: string }) {
  return (
    <>
      <span className="block truncate font-semibold">{author}</span>
      <span className={`block truncate ${replyTo.deleted ? "italic" : ""}`}>
        {replyTo.deleted
          ? "Message deleted"
          : replyTo.type === "IMAGE"
            ? "Image"
            : replyTo.content}
      </span>
    </>
  );
}
