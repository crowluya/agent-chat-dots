import type { RequestPriority } from "./request-scheduler.ts";
import { api, type TaskLog } from "./api.ts";
import { orderedLogs } from "./tool-activity.ts";

export const TASK_MESSAGE_POLL_MS = 500;
export const TASK_MESSAGE_RECONCILE_MS = 2000;

export function taskMessageReader(
  read: (
    endpoint: string,
    workspace: string,
    init?: RequestInit & {
      requestPriority?: RequestPriority;
      onRequestQueued?: (promote: () => void) => void;
    },
  ) => Promise<TaskLog[]> = api,
) {
  const cache = new Map<
    string,
    {
      rows: TaskLog[];
      cursor: number | null;
      at: number;
      metricsVersion: number;
      liveVersion: number;
      denied?: boolean;
      pushed: Map<number, { row: TaskLog; version: number }>;
      request?: Promise<TaskLog[]>;
      controller?: AbortController;
      promote?: () => void;
      consumers: Set<object>;
    }
  >();
  const consume = (
    entry: {
      request?: Promise<TaskLog[]>;
      controller?: AbortController;
      consumers: Set<object>;
    },
    signal?: AbortSignal,
  ) => {
    const request = entry.request!;
    const token = {};
    entry.consumers.add(token);
    return new Promise<TaskLog[]>((resolve, reject) => {
      const clear = () => {
        entry.consumers.delete(token);
        signal?.removeEventListener("abort", aborted);
      };
      const aborted = () => {
        clear();
        reject(signal?.reason);
        if (!entry.consumers.size) entry.controller?.abort();
      };
      signal?.addEventListener("abort", aborted, { once: true });
      request.then(
        (rows) => {
          clear();
          resolve(rows);
        },
        (error) => {
          clear();
          reject(error);
        },
      );
      if (signal?.aborted) aborted();
    });
  };
  async function load(
    user: string,
    workspace: string,
    task: string,
    signal?: AbortSignal,
    priority: RequestPriority = "background",
  ) {
    signal?.throwIfAborted();
    const key = JSON.stringify([user, workspace, task]);
    let entry = cache.get(key);
    if (entry?.request && entry.controller?.signal.aborted) {
      entry = {
        ...entry,
        request: undefined,
        controller: undefined,
        consumers: new Set(),
      };
      cache.set(key, entry);
    }
    if (!entry) {
      entry = {
        rows: [],
        cursor: null,
        at: 0,
        metricsVersion: 0,
        liveVersion: 0,
        pushed: new Map(),
        consumers: new Set(),
      };
      cache.set(key, entry);
    }
    if (entry.request) {
      if (priority === "foreground") entry.promote?.();
      return consume(entry, signal);
    }
    // Leave room for timer jitter: a poll arriving just before 500ms must
    // still read fresh data, while nearby consumers share the same snapshot.
    if (Date.now() - entry.at < TASK_MESSAGE_POLL_MS / 2) return entry.rows;
    const current = entry;
    const startedAt = Date.now();
    const metricsVersion = current.metricsVersion;
    const liveVersion = current.liveVersion;
    current.controller = new AbortController();
    const readSignal = AbortSignal.any([
      current.controller.signal,
      AbortSignal.timeout(65000),
    ]);
    current.request = (async () => {
      try {
        const delta = await read(
          `/api/tasks/${task}/messages${current.cursor === null ? "" : `?since=${current.cursor}`}`,
          workspace,
          {
            signal: readSignal,
            requestPriority: priority,
            onRequestQueued: (promote) => {
              current.promote = promote;
            },
          },
        );
        // The gateway returns complete local metric snapshots on every read.
        // Replace them so recovered/missing samples cannot leave stale badges.
        current.denied = false;
        current.rows = orderedLogs([
          ...current.rows.filter(
            (row) => !(row.type === "generation_metrics" && row.seq < 0),
          ),
          ...delta.filter(
            (row) => !(row.type === "generation_metrics" && row.seq < 0),
          ),
          ...[...current.pushed.values()]
            .filter((p) => p.version > liveVersion)
            .map((p) => p.row),
          ...(current.metricsVersion === metricsVersion
            ? delta
            : current.rows
          ).filter((row) => row.type === "generation_metrics" && row.seq < 0),
        ]);
        for (const [seq, value] of current.pushed)
          if (value.version <= liveVersion) current.pushed.delete(seq);
        // Only REST advances the cursor. Live events can arrive across gaps.
        const native = delta.filter(
          (row) => !(row.type === "generation_metrics" && row.seq < 0),
        );
        if (native.length)
          current.cursor = native.reduce(
            (cursor, row) => Math.max(cursor, row.seq),
            current.cursor ?? -1,
          );
        // Freshness starts with the request, so response latency does not
        // turn a 500ms poll into a one-second poll. In-flight reads are shared.
        current.at = startedAt;
        return current.rows;
      } catch (error) {
        if (
          error &&
          typeof error === "object" &&
          "status" in error &&
          [401, 403, 404, 410].includes(Number(error.status))
        ) {
          current.rows = [];
          current.cursor = null;
          current.denied = true;
          current.pushed.clear();
        }
        throw error;
      } finally {
        current.request = undefined;
        current.controller = undefined;
        current.promote = undefined;
        if (cache.size > 50)
          for (const [oldKey, old] of cache) {
            if (oldKey !== key && !old.request) {
              cache.delete(oldKey);
              break;
            }
          }
      }
    })();
    return consume(current, signal);
  }
  return Object.assign(load, {
    peek(user: string, workspace: string, task: string) {
      const entry = cache.get(JSON.stringify([user, workspace, task]));
      return entry && !entry.denied ? entry.rows : [];
    },
    ingest(user: string, workspace: string, row: TaskLog) {
      if (
        typeof row.task_id !== "string" ||
        !Number.isSafeInteger(row.seq) ||
        row.seq < 0 ||
        typeof row.type !== "string" ||
        row.type === "generation_metrics"
      )
        return;
      const key = JSON.stringify([user, workspace, row.task_id]);
      let entry = cache.get(key);
      if (!entry) {
        entry = {
          rows: [],
          cursor: null,
          at: 0,
          metricsVersion: 0,
          liveVersion: 0,
          pushed: new Map(),
          consumers: new Set(),
        };
        cache.set(key, entry);
      }
      if (entry.denied) return;
      entry.pushed.set(row.seq, { row, version: ++entry.liveVersion });
      const merged = orderedLogs([...entry.rows, row]);
      // Bound a live-only preview; never trim history already repaired by REST.
      entry.rows = entry.cursor === null ? merged.slice(-2000) : merged;
      while (entry.pushed.size > 2000)
        entry.pushed.delete(entry.pushed.keys().next().value!);
      if (cache.size > 50)
        for (const [old, value] of cache)
          if (old !== key && !value.request) {
            cache.delete(old);
            break;
          }
    },
    replaceMetrics(
      user: string,
      workspace: string,
      task: string,
      rows: TaskLog[],
    ) {
      const entry = cache.get(JSON.stringify([user, workspace, task]));
      if (!entry) return;
      entry.metricsVersion++;
      entry.rows = orderedLogs([
        ...entry.rows.filter(
          (row) => !(row.type === "generation_metrics" && row.seq < 0),
        ),
        ...rows,
      ]);
    },
    cancel(user: string, workspace: string) {
      for (const [key, entry] of cache) {
        const [actor, scope] = JSON.parse(key);
        if (actor === user && scope === workspace) entry.controller?.abort();
      }
    },
  });
}

export const readTaskMessages = taskMessageReader();

// Scope pushed rows to the task displayed by this card. REST is the canonical
// repair for replayed or shorter push fragments; only REST advances its cursor.
export function mergeReplyRows(
  rest: TaskLog[],
  pushed: TaskLog[],
  task?: string,
) {
  return orderedLogs([
    ...pushed.filter(
      (row) =>
        row.task_id === task &&
        Number.isSafeInteger(row.seq) &&
        row.seq >= 0 &&
        row.type !== "generation_metrics",
    ),
    ...rest,
  ]);
}
