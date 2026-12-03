import { api } from "./api.ts";
import type { RequestPriority } from "./request-scheduler.ts";

type Read = <T>(
  path: string,
  workspace: string,
  init: {
    signal: AbortSignal;
    requestPriority: RequestPriority;
    onRequestQueued?: (promote: () => void) => void;
  },
) => Promise<T>;
// Per confirmed login/cache instance. Share only concurrent/latest-page reads,
// never writes or persisted authorization. Cancellation belongs to each consumer.
export function createChatPageReader(read: Read = api, now = Date.now) {
  type Entry = {
    request: Promise<unknown>;
    controller: AbortController;
    users: Set<object>;
    settled: boolean;
    at: number;
    promote?: () => void;
    foreground: boolean;
  };
  const entries = new Map<string, Entry>();
  return {
    read<T>(
      path: string,
      workspace: string,
      signal: AbortSignal,
      priority: RequestPriority = "foreground",
    ): Promise<T> {
      if (signal.aborted) return Promise.reject(signal.reason);
      const key = JSON.stringify([workspace, path]);
      let entry = entries.get(key);
      if (
        entry?.settled &&
        (priority === "background" ||
          entry.foreground ||
          now() - entry.at >= 1500)
      ) {
        entries.delete(key);
        entry = undefined;
      }
      if (entry?.controller.signal.aborted) {
        entries.delete(key);
        entry = undefined;
      }
      if (!entry) {
        const current: Entry = {
          request: Promise.resolve(),
          controller: new AbortController(),
          users: new Set(),
          settled: false,
          at: 0,
          foreground: priority === "foreground",
        };
        entry = current;
        entries.set(key, current);
        current.request = Promise.resolve()
          .then(() =>
            read<T>(path, workspace, {
              signal: AbortSignal.any([
                current.controller.signal,
                AbortSignal.timeout(65000),
              ]),
              requestPriority: current.foreground ? "foreground" : "background",
              onRequestQueued: (promote) => {
                current.promote = promote;
                if (current.foreground) promote();
              },
            }),
          )
          .then(
            (value) => {
              current.settled = true;
              current.at = now();
              for (const [old, row] of entries)
                if (
                  row.settled &&
                  (now() - row.at >= 1500 || entries.size > 16)
                )
                  entries.delete(old);
              return value;
            },
            (error) => {
              current.settled = true;
              if (entries.get(key) === current) entries.delete(key);
              throw error;
            },
          );
      }
      if (priority === "foreground") {
        entry.foreground = true;
        entry.promote?.();
      }
      const current = entry,
        token = {};
      current.users.add(token);
      return new Promise<T>((resolve, reject) => {
        const clean = () => {
          current.users.delete(token);
          signal.removeEventListener("abort", abort);
          current.controller.signal.removeEventListener("abort", stop);
        };
        const abort = () => {
          clean();
          reject(signal.reason);
          if (!current.users.size && !current.settled)
            current.controller.abort();
        };
        const stop = () => {
          clean();
          reject(current.controller.signal.reason);
        };
        signal.addEventListener("abort", abort, { once: true });
        current.controller.signal.addEventListener("abort", stop, {
          once: true,
        });
        current.request.then(
          (value) => {
            clean();
            resolve(value as T);
          },
          (error) => {
            clean();
            reject(error);
          },
        );
        if (signal.aborted) abort();
        else if (current.controller.signal.aborted) stop();
      });
    },
    clear() {
      for (const row of entries.values()) row.controller.abort();
      entries.clear();
    },
  };
}
