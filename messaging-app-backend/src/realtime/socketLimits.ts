type Limit = { burst: number; perSecond: number };

/** Well above what a person with several tabs open can reach. */
export const SOCKET_LIMITS = {
  send: { burst: 30, perSecond: 5 },
  join: { burst: 30, perSecond: 5 },
  typing: { burst: 60, perSecond: 10 },
  // A busy open chat marks itself read for every message that arrives, in every tab.
  read: { burst: 60, perSecond: 20 },
} satisfies Record<string, Limit>;

export type LimitedAction = keyof typeof SOCKET_LIMITS;

const ACTION_BY_EVENT = new Map<string, LimitedAction>([
  ["ms", "send"],
  ["mn", "send"],
  ["message:new", "send"],
  ["cj", "join"],
  ["chat:join", "join"],
  ["ts", "typing"],
  ["tp", "typing"],
  ["typing:start", "typing"],
  ["typing:stop", "typing"],
  ["mr", "read"],
  ["message:read", "read"],
]);

const SWEEP_MS = 60_000;

// Kept per user, not per socket, so more tabs or a reconnect do not raise the limit.
const buckets = new Map<string, { tokens: number; updatedAt: number; limit: Limit }>();
let lastSweep = 0;

export const clearSocketLimits = () => buckets.clear();

const refill = (bucket: { tokens: number; updatedAt: number; limit: Limit }, now: number) =>
  Math.min(
    bucket.limit.burst,
    bucket.tokens + ((now - bucket.updatedAt) / 1000) * bucket.limit.perSecond,
  );

/** Counts one event. Gives the action it exceeded the limit for, or null when it may go ahead. */
export const exceededSocketLimit = (
  userId: string,
  event: string,
  now = Date.now(),
): LimitedAction | null => {
  const action = ACTION_BY_EVENT.get(event);
  if (!action) return null;

  if (now - lastSweep > SWEEP_MS) {
    lastSweep = now;
    for (const [key, bucket] of buckets) {
      if (refill(bucket, now) >= bucket.limit.burst) buckets.delete(key);
    }
  }

  const key = `${action}:${userId}`;
  const limit = SOCKET_LIMITS[action];
  const bucket = buckets.get(key) ?? { tokens: limit.burst, updatedAt: now, limit };
  bucket.tokens = refill(bucket, now);
  bucket.updatedAt = now;
  buckets.set(key, bucket);
  if (bucket.tokens < 1) return action;
  bucket.tokens -= 1;
  return null;
};
