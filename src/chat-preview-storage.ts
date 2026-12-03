import type { HistoryCache } from "./chat-history-cache.ts";
import { CHAT_DISK_LIMIT, CHAT_DISK_TTL, type ChatDisk } from "./chat-disk.ts";

export const CHAT_PREVIEW_KEY = "acs-chat-preview:v1";
export const CHAT_PREVIEW_TTL = 24 * 60 * 60_000;
const MAX_CHARACTERS = 1024 * 1024;
type Rows = [string, { value: unknown; at: number }][];
type Snapshot = Record<string, Rows>;
type TabStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

// A single bounded tab-local preview. The caller supplies an identity confirmed
// by the server; neither storage nor a preview grants permission to write.
export function createChatPreviewStorage(
  owner: string,
  storage?: TabStorage,
  now = Date.now,
  disk?: ChatDisk,
) {
  const limit = disk ? CHAT_DISK_LIMIT : MAX_CHARACTERS;
  const ttl = disk ? CHAT_DISK_TTL : CHAT_PREVIEW_TTL;
  let saved: Snapshot = {};
  try {
    const raw = storage?.getItem(CHAT_PREVIEW_KEY);
    if (raw && raw.length <= MAX_CHARACTERS) {
      const parsed = JSON.parse(raw);
      if (
        parsed.owner === owner &&
        parsed.caches &&
        typeof parsed.caches === "object"
      )
        saved = parsed.caches;
    }
  } catch {
    /* Disabled or corrupt storage falls back to memory. */
  }
  const caches = new Map<string, () => Rows>();
  const restore = new Map<string, () => void>();
  let queued = false;
  let positionTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let hydrated = !disk;
  let dirty = false;
  let writes = Promise.resolve();
  const ready = disk
    ? disk
        .load()
        .then((raw) => {
          if (!raw || disposed || raw.length > limit) return;
          const parsed = JSON.parse(raw);
          if (
            parsed.owner !== owner ||
            !parsed.caches ||
            typeof parsed.caches !== "object"
          )
            return;
          saved = parsed.caches;
          for (const apply of restore.values()) apply();
        })
        .catch(() => {
          // Do not overwrite unread data when IndexedDB is blocked/unavailable.
          disk = undefined;
        })
        .finally(() => {
          hydrated = true;
          if (dirty && !disposed) flush();
        })
    : Promise.resolve();
  const persist = (action: () => Promise<void>) => {
    writes = writes.then(action).catch(() => {});
  };
  const flush = () => {
    clearTimeout(positionTimer);
    positionTimer = undefined;
    queued = false;
    if (disposed) return;
    if (!hydrated) {
      dirty = true;
      return;
    }
    if (!storage && !disk) return;
    const snapshot: Snapshot = Object.fromEntries(
      [...caches].map(([name, read]) => [name, read()]),
    );
    let value = JSON.stringify({ owner, caches: snapshot });
    // Evict the oldest rows, not drafts or unrelated application storage.
    const oldest = Object.entries(snapshot)
      .flatMap(([name, rows]) =>
        rows.map(([key, row]) => ({ name, key, at: row.at })),
      )
      .sort((a, b) => {
        const keep = (name: string) =>
          ["shell", "sessions", "groups"].includes(name);
        return Number(keep(a.name)) - Number(keep(b.name)) || a.at - b.at;
      });
    while (value.length > limit && oldest.length) {
      const row = oldest.shift()!;
      snapshot[row.name] = snapshot[row.name].filter(
        ([key]) => key !== row.key,
      );
      value = JSON.stringify({ owner, caches: snapshot });
    }
    if (disk) {
      const target = disk;
      persist(() => target.save(value));
    }
    dirty = false;
    // The small tab preview is a migration/fallback only; large snapshots live
    // in IndexedDB, avoiding synchronous multi-megabyte writes on navigation.
    if (disk || !storage) return;
    try {
      if (Object.values(snapshot).every((rows) => !rows.length))
        storage.removeItem(CHAT_PREVIEW_KEY);
      else storage.setItem(CHAT_PREVIEW_KEY, value);
    } catch {
      // A quota failure must not leave an older preview looking current.
      try {
        storage.removeItem(CHAT_PREVIEW_KEY);
      } catch {}
    }
  };
  const changed = (positionOnly = false) => {
    dirty = true;
    // Scroll positions update every animation frame. Keep them in memory
    // immediately, but avoid serializing every transcript on each frame.
    if (disk && positionOnly) {
      if (!positionTimer && !queued) positionTimer = setTimeout(flush, 500);
      return;
    }
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      if (queued) flush();
    });
  };
  return {
    ready,
    async settled() {
      await ready;
      if (dirty && !disposed) flush();
      await writes;
    },
    release() {
      void ready.then(() => {
        if (dirty) flush();
        disposed = true;
        queued = false;
      });
    },
    dispose() {
      disposed = true;
      queued = false;
      clearTimeout(positionTimer);
      if (disk) {
        const target = disk;
        persist(() => target.remove());
      }
      try {
        const raw = storage?.getItem(CHAT_PREVIEW_KEY);
        if (raw && JSON.parse(raw).owner === owner)
          storage?.removeItem(CHAT_PREVIEW_KEY);
      } catch {}
    },
    initial<T>(
      name: string,
      valid: (value: unknown) => value is T,
      normalize: (value: T) => T = (value) => value,
    ): [string, { value: T; at: number }][] {
      const rows = saved[name];
      if (!Array.isArray(rows)) return [];
      return rows
        .filter(
          (row): row is [string, { value: T; at: number }] =>
            Array.isArray(row) &&
            row.length === 2 &&
            typeof row[0] === "string" &&
            row[1] &&
            Number.isFinite(row[1].at) &&
            row[1].at <= now() &&
            now() - row[1].at < ttl &&
            valid(row[1].value),
        )
        .map(([key, row]) => [key, { ...row, value: normalize(row.value) }]);
    },
    bind<T>(
      name: string,
      cache: HistoryCache<T>,
      valid: (value: unknown) => value is T,
      normalize: (value: T) => T = (value) => value,
    ): HistoryCache<T> {
      caches.set(name, () => cache.snapshot());
      restore.set(name, () => {
        cache.restore(this.initial(name, valid, normalize));
      });
      return {
        ...cache,
        set(key, value) {
          cache.set(key, value);
          changed(name === "positions");
        },
        delete(key) {
          cache.delete(key);
          flush();
        },
        clear() {
          cache.clear();
          flush();
        },
      };
    },
    flush,
  };
}
