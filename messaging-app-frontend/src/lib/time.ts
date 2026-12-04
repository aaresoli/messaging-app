const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
});

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

const formattedTimeCache = new Map<string, string>();

export const formatTime = (value: string) => {
  const cached = formattedTimeCache.get(value);
  if (cached) return cached;

  const formatted = timeFormatter.format(new Date(value));
  if (formattedTimeCache.size >= 500) {
    const oldest = formattedTimeCache.keys().next().value;
    if (oldest !== undefined) formattedTimeCache.delete(oldest);
  }
  formattedTimeCache.set(value, formatted);
  return formatted;
};

export const formatRelative = (value?: string) => {
  if (!value) return "";
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return "";
  const diff = Date.now() - ms;
  if (diff < 60_000) return "now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`;
  return dateFormatter.format(new Date(ms));
};

export const fullName = (user: { firstName: string; lastName: string }) =>
  `${user.firstName} ${user.lastName}`;
