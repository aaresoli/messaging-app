type CacheEntry<T> = {
  value: T;
  expiresAt: number;
};

class BoundedTtlCache<K, V> {
  private readonly store = new Map<K, CacheEntry<V>>();
  private readonly maxSize: number;
  private readonly ttlMs: number;

  constructor(maxSize: number, ttlMs: number) {
    this.maxSize = maxSize;
    this.ttlMs = ttlMs;
  }

  get(key: K): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: K, value: V): void {
    if (this.store.size >= this.maxSize && !this.store.has(key)) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    this.store.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }

  delete(key: K): void {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }
}

export type CachedChatMembers = {
  ids: string[];
  set: Set<string>;
};

export type CachedUserProfile = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  avatar: string | null;
  about: string | null;
  isOnline: boolean;
  lastSeen: Date | string;
};

export const chatMembersCache = new BoundedTtlCache<string, CachedChatMembers>(5000, 60_000);
export const userProfileCache = new BoundedTtlCache<string, CachedUserProfile>(5000, 30_000);

export const setCachedChatMembers = (chatId: string, memberIds: string[]) => {
  const entry = { ids: memberIds, set: new Set(memberIds) };
  chatMembersCache.set(chatId, entry);
  return entry;
};

// A read that started before a membership change can finish after it. These counters let it notice, so
// it does not put a removed member back in the cache.
let membershipClock = 0;
const membershipChanges = new BoundedTtlCache<string, number>(5000, 60_000);

/** Take this before reading members, and pass it to `cacheChatMembersSince`. */
export const membershipTime = () => membershipClock;

/** Caches what was read, unless the chat's members changed since. Returns false if they did. */
export const cacheChatMembersSince = (since: number, chatId: string, memberIds: string[]) => {
  if ((membershipChanges.get(chatId) ?? 0) > since) return false;
  setCachedChatMembers(chatId, memberIds);
  return true;
};

export const invalidateChatMembers = (chatId: string) => {
  chatMembersCache.delete(chatId);
  membershipChanges.set(chatId, ++membershipClock);
};

export const invalidateUserProfile = (userId: string) => {
  userProfileCache.delete(userId);
};
