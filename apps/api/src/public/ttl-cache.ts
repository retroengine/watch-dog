export type TtlCache<T> = {
  /** The cached value for `key`, or `load()`'s result, which is then kept for the TTL. */
  get(key: string, load: () => Promise<T>): Promise<T>;
  delete(key: string): void;
  readonly size: number;
};

/**
 * A small in-memory cache for public endpoints (section M10 step 5: each slug for 30 seconds). Requests that
 * arrive while a key is loading share that one load, so a burst of visitors costs one database read.
 * Failures are never cached: an unknown slug is a fresh lookup every time, and a page that was just
 * published shows up at once. At most `maxEntries` keys; the oldest goes first. One API instance holds it,
 * which is enough until section 20's triggers for a shared cache.
 */
export function createTtlCache<T>(options: { ttlMs: number; maxEntries: number; now?: () => number }): TtlCache<T> {
  const now = options.now ?? Date.now;
  const entries = new Map<string, { value: Promise<T>; expiresAt: number }>();

  return {
    get(key, load) {
      const hit = entries.get(key);
      if (hit && hit.expiresAt > now()) return hit.value;
      entries.delete(key);
      while (entries.size >= options.maxEntries) {
        const oldest = entries.keys().next();
        if (oldest.done) break;
        entries.delete(oldest.value);
      }
      const value = load();
      const entry = { value, expiresAt: now() + options.ttlMs };
      entries.set(key, entry);
      // Drop a failed load, unless a newer entry has replaced it meanwhile.
      value.catch(() => {
        if (entries.get(key) === entry) entries.delete(key);
      });
      return value;
    },
    delete(key) {
      entries.delete(key);
    },
    get size() {
      return entries.size;
    },
  };
}
