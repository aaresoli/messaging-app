import type { Message } from "../types";

const GROUP_GAP_MS = 5 * 60_000;

const isSameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

export const dayLabel = (value: string, now = new Date()) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  if (isSameDay(date, now)) return "Today";
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (isSameDay(date, yesterday)) return "Yesterday";
  return date.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
};

type Placed = Pick<Message, "senderId" | "createdAt">;

export const startsDay = (previous: Placed | undefined, message: Placed) =>
  !previous || !isSameDay(new Date(previous.createdAt), new Date(message.createdAt));

/** Whether a message reads as a continuation of the one above it. */
export const continuesGroup = (previous: Placed | undefined, message: Placed) =>
  previous !== undefined &&
  previous.senderId === message.senderId &&
  !startsDay(previous, message) &&
  Date.parse(message.createdAt) - Date.parse(previous.createdAt) < GROUP_GAP_MS;
