// Bounded snapshots owned by an authenticated session, never a cross-user
// singleton. Optional initial rows retain their original validation timestamps.
export type HistoryCache<T> = {
  get: (key: string) => T | undefined;
  set: (key: string, value: T) => void;
  delete: (key: string) => void;
  clear: () => void;
  snapshot: () => [string, { value: T; at: number }][];
  restore: (rows: [string, { value: T; at: number }][]) => void;
};
export function createHistoryCache<T>({
  ttl = 5 * 60_000,
  maxEntries = 12,
  maxBytes = 8 * 1024 * 1024,
  now = Date.now,
  initial = [],
}: {
  ttl?: number;
  maxEntries?: number;
  maxBytes?: number;
  now?: () => number;
  initial?: [string, { value: T; at: number }][];
} = {}): HistoryCache<T> {
  const entries = new Map<string, { value: T; at: number; bytes: number }>();
  let used = 0;
  const changed = new Set<string>();
  let cleared = false;
  const remove = (key: string) => {
    const old = entries.get(key);
    if (old) used -= old.bytes;
    entries.delete(key);
  };
  const put = (key: string, value: T, at: number) => {
    remove(key);
    const bytes = new TextEncoder().encode(JSON.stringify(value)).byteLength;
    if (bytes > maxBytes) return;
    entries.set(key, { value, bytes, at });
    used += bytes;
    while (entries.size > maxEntries || used > maxBytes)
      remove(entries.keys().next().value!);
  };
  for (const [key, row] of initial)
    if (row.at <= now() && now() - row.at < ttl) put(key, row.value, row.at);
  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return;
      if (now() - entry.at >= ttl) {
        remove(key);
        return;
      }
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set(key, value) {
      changed.add(key);
      put(key, value, now());
    },
    restore(rows) {
      for (const [key, row] of rows)
        if (
          !cleared &&
          !changed.has(key) &&
          row.at <= now() &&
          now() - row.at < ttl &&
          (!entries.has(key) || entries.get(key)!.at < row.at)
        )
          put(key, row.value, row.at);
    },
    delete(key) {
      changed.add(key);
      remove(key);
    },
    clear() {
      cleared = true;
      entries.clear();
      used = 0;
    },
    snapshot() {
      for (const [key, row] of entries) if (now() - row.at >= ttl) remove(key);
      return [...entries].map(([key, { value, at }]) => [key, { value, at }]);
    },
  };
}
export const HISTORY_FIRST_PAGE = 20;
export const HISTORY_CACHE_ROWS = 200;
export function historyCacheKey(
  user: string,
  workspace: string,
  kind: string,
  id: string,
) {
  return JSON.stringify([user, workspace, kind, id]);
}
