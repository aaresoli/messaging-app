import { continuesGroup, dayLabel, startsDay } from "../../lib/days";
import { fullName } from "../../lib/time";
import type { Message, SenderSummary } from "../../types";

/** What goes above a message: the day when it changes, and who is speaking in a group. */
export function MessageGroupHead({
  message,
  previous,
  sender,
}: {
  message: Message;
  previous: Message | undefined;
  /** Left out when the name is already clear. */
  sender: SenderSummary | undefined;
}) {
  if (continuesGroup(previous, message)) return <div className="h-1" />;
  return (
    <>
      {startsDay(previous, message) && (
        <p className="flex items-center gap-3 pt-4 pb-1 text-xs font-semibold text-muted before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
          {dayLabel(message.createdAt)}
        </p>
      )}
      <div className="h-3" />
      {sender && (
        <p className="mb-1 truncate pl-11 text-xs font-semibold text-muted">
          {fullName(sender)}
        </p>
      )}
    </>
  );
}
