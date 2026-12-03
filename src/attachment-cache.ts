import { t as translate } from "./i18n.ts";
import type { Attachment } from "./api.ts";

// Instantiate per authenticated user/workspace. Never persist private blobs in
// an origin-wide browser HTTP cache. A warm read still rechecks native access.
export function createAttachmentCache({
  authorize,
  download,
  now = Date.now,
  ttl = 30 * 60_000,
  maxBytes = 32 * 1024 * 1024,
  maxEntries = 128,
  createURL = (blob: Blob) => URL.createObjectURL(blob),
  revokeURL = (url: string) => URL.revokeObjectURL(url),
}: {
  authorize: (file: Attachment, signal: AbortSignal) => Promise<Attachment>;
  download: (
    file: Attachment,
    image: boolean,
    signal: AbortSignal,
    thumbnail?: boolean,
  ) => Promise<Blob>;
  now?: () => number;
  ttl?: number;
  maxBytes?: number;
  maxEntries?: number;
  createURL?: (blob: Blob) => string;
  revokeURL?: (url: string) => void;
}) {
  const entries = new Map<
    string,
    { file: Attachment; blob: Blob; at: number; url?: string }
  >();
  const flights = new Map<
    string,
    { promise: Promise<Blob>; controller: AbortController; fileID: string }
  >();
  const listeners = new Map<
    string,
    { fileID: string; callbacks: Set<() => void> }
  >();
  let used = 0,
    generation = 0;
  const key = (file: Attachment, image: boolean, thumbnail = false) =>
    `${file.id}:${image}:${thumbnail}`;
  const remove = (id: string) => {
    const entry = entries.get(id);
    if (entry) {
      used -= entry.blob.size;
      if (entry.url) revokeURL(entry.url);
    }
    entries.delete(id);
  };
  const find = (file: Attachment, image: boolean, thumbnail = false) => {
    const candidates = [key(file, image, thumbnail)];
    if (image && thumbnail) candidates.push(key(file, true));
    for (const cacheKey of candidates) {
      const entry = entries.get(cacheKey);
      if (!entry) continue;
      if (
        now() - entry.at >= ttl ||
        entry.file.size_bytes !== file.size_bytes ||
        entry.file.content_type !== file.content_type
      ) {
        remove(cacheKey);
        continue;
      }
      return { cacheKey, entry };
    }
  };
  const invalidate = (fileID: string) => {
    for (const flight of flights.values())
      if (flight.fileID === fileID) flight.controller.abort();
    for (const [cacheKey, entry] of entries)
      if (entry.file.id === fileID) remove(cacheKey);
    for (const row of listeners.values())
      if (row.fileID === fileID)
        for (const listener of row.callbacks) listener();
  };
  return {
    imageURL(file: Attachment, thumbnail = false) {
      const found = find(file, true, thumbnail);
      if (!found) return undefined;
      const { cacheKey, entry } = found;
      entries.delete(cacheKey);
      entries.set(cacheKey, entry);
      return (entry.url ||= createURL(entry.blob));
    },
    subscribe(
      file: Attachment,
      image: boolean,
      listener: () => void,
      thumbnail = false,
    ) {
      const id = key(file, image, thumbnail);
      if (!listeners.has(id))
        listeners.set(id, { fileID: file.id, callbacks: new Set() });
      listeners.get(id)!.callbacks.add(listener);
      return () => {
        const row = listeners.get(id);
        row?.callbacks.delete(listener);
        if (!row?.callbacks.size) listeners.delete(id);
      };
    },
    load(file: Attachment, image: boolean, force = false, thumbnail = false) {
      const id = key(file, image, thumbnail);
      const existing = flights.get(id);
      if (existing) return existing.promise;
      if (force) remove(id);
      const controller = new AbortController(),
        epoch = generation;
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(65000),
      ]);
      const promise = (async () => {
        try {
          const found = force ? undefined : find(file, image, thumbnail);
          if (found) {
            const current = await authorize(file, signal);
            signal.throwIfAborted();
            if (epoch !== generation)
              throw new DOMException("Cache scope changed", "AbortError");
            if (current.id !== file.id) {
              invalidate(file.id);
              throw Error(translate("附件身份核对失败，请重新打开会话。"));
            }
            if (
              entries.get(found.cacheKey) === found.entry &&
              now() - found.entry.at < ttl &&
              current.size_bytes === found.entry.file.size_bytes &&
              current.content_type === found.entry.file.content_type
            ) {
              entries.delete(found.cacheKey);
              entries.set(found.cacheKey, found.entry);
              return found.entry.blob;
            }
            for (const [cacheKey, entry] of entries)
              if (entry.file.id === file.id) remove(cacheKey);
            file = current;
          }
          const blob = await download(file, image, signal, thumbnail);
          signal.throwIfAborted();
          if (epoch !== generation)
            throw new DOMException("Cache scope changed", "AbortError");
          remove(id);
          if (blob.size <= maxBytes) {
            entries.set(id, { file, blob, at: now() });
            used += blob.size;
            while (used > maxBytes || entries.size > maxEntries)
              remove(entries.keys().next().value!);
          }
          return blob;
        } catch (error) {
          if (signal.aborted && signal.reason?.name === "TimeoutError")
            throw Error(translate("附件读取超时，请重试。"));
          if (
            error &&
            typeof error === "object" &&
            "status" in error &&
            [401, 403, 404, 410].includes(Number(error.status))
          )
            invalidate(file.id);
          throw error;
        }
      })().finally(() => {
        if (flights.get(id)?.promise === promise) flights.delete(id);
      });
      flights.set(id, { promise, controller, fileID: file.id });
      return promise;
    },
    clear() {
      generation++;
      for (const flight of flights.values()) flight.controller.abort();
      flights.clear();
      const ids = new Set([...entries.values()].map((entry) => entry.file.id));
      for (const row of listeners.values()) ids.add(row.fileID);
      for (const id of ids) invalidate(id);
    },
  };
}
export type AttachmentCache = ReturnType<typeof createAttachmentCache>;
