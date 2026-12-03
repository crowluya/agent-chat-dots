import { sessionIdentity, sameSession } from "./browser-session.ts";
import { cachePrincipal } from "./management-client.ts";
import type { TaskLog } from "./api.ts";
import { readTaskMessages } from "./task-messages.ts";

export type MetricSnapshot = {
  connected: boolean;
  rows: TaskLog[] | null;
  revoked: boolean;
};
export const EMPTY_METRICS: MetricSnapshot = {
  connected: false,
  rows: null,
  revoked: false,
};
export function withMetricSnapshot(rows: TaskLog[], snapshot: MetricSnapshot) {
  if (!snapshot.connected && !snapshot.revoked) return rows;
  return [
    ...rows.filter((row) => row.type !== "generation_metrics"),
    ...(snapshot.rows || []),
  ];
}
type Source = Pick<EventSource, "close" | "onmessage" | "onerror">;
type Entry = { value: MetricSnapshot; listeners: Set<() => void> };
type Channel = {
  user: string;
  entries: Map<string, Entry>;
  source?: Source;
  scheduled: boolean;
  watchdog?: ReturnType<typeof setTimeout>;
};

// One scoped stream per user/workspace; task cards share subscriptions. Native
// transcript cursors never enter this replacement-snapshot channel.
export function metricEventStore(
  connect: (url: string, owner?: string) => Source = (url, owner) => {
    const identity = sessionIdentity();
    if (identity && owner !== cachePrincipal(identity))
      throw Error("Stale metrics session");
    return new EventSource(
      url +
        (identity
          ? `&generation=${encodeURIComponent(identity.generation)}`
          : ""),
    );
  },
  received?: (
    user: string,
    workspace: string,
    task: string,
    rows: TaskLog[],
  ) => void,
) {
  const channels = new Map<string, Channel>();
  const key = (user: string, workspace: string) =>
    JSON.stringify([user, workspace]);
  const emit = (entry: Entry, value: MetricSnapshot) => {
    entry.value = value;
    for (const listener of entry.listeners) listener();
  };
  const rebuild = (channel: Channel, workspace: string) => {
    if (channel.scheduled) return;
    channel.scheduled = true;
    queueMicrotask(() => {
      channel.scheduled = false;
      clearTimeout(channel.watchdog);
      channel.source?.close();
      channel.source = undefined;
      for (const entry of channel.entries.values())
        emit(entry, { ...entry.value, connected: false });
      const tasks = [...channel.entries.keys()].slice(0, 16);
      if (!tasks.length) return;
      const query = new URLSearchParams({ workspace_id: workspace });
      for (const task of tasks) query.append("task_id", task);
      let source: Source;
      try {
        source = connect(
          `/app/generation-metrics/events?${query}`,
          channel.user,
        );
      } catch {
        return;
      }
      channel.source = source;
      const ownerIdentity = sessionIdentity();
      const current = () =>
        channel.source === source &&
        (!ownerIdentity || sameSession(ownerIdentity));
      const touch = () => {
        clearTimeout(channel.watchdog);
        channel.watchdog = setTimeout(() => {
          if (current()) rebuild(channel, workspace);
        }, 45000);
      };
      touch();
      source.onmessage = (event) => {
        if (!current()) return;
        touch();
        try {
          const frame = JSON.parse(event.data);
          if (frame.type === "metrics:unsupported") {
            source.close();
            clearTimeout(channel.watchdog);
            channel.source = undefined;
            return;
          }
          const entry = channel.entries.get(frame.task_id);
          if (!entry || !tasks.includes(frame.task_id)) return;
          if (frame.type === "metrics:revoked") {
            received?.(channel.user, workspace, frame.task_id, []);
            emit(entry, { connected: false, rows: [], revoked: true });
          } else if (frame.type === "metrics:snapshot") {
            const valid =
              Array.isArray(frame.rows) &&
              frame.rows.every(
                (row: TaskLog) =>
                  row &&
                  row.task_id === frame.task_id &&
                  row.type === "generation_metrics" &&
                  Number.isSafeInteger(row.seq) &&
                  row.seq < 0,
              );
            // Invalid snapshots clear a previous speed instead of preserving it.
            received?.(
              channel.user,
              workspace,
              frame.task_id,
              valid ? frame.rows : [],
            );
            emit(
              entry,
              valid
                ? { connected: true, rows: frame.rows, revoked: false }
                : { connected: false, rows: [], revoked: true },
            );
          }
        } catch {
          /* Native EventSource reconnect and REST remain available. */
        }
      };
      source.onerror = () => {
        if (!current()) return;
        clearTimeout(channel.watchdog);
        for (const task of tasks) {
          const entry = channel.entries.get(task);
          if (entry) emit(entry, { ...entry.value, connected: false });
        }
      };
    });
  };
  return {
    get(user: string, workspace: string, task: string): MetricSnapshot {
      return (
        channels.get(key(user, workspace))?.entries.get(task)?.value ||
        EMPTY_METRICS
      );
    },
    subscribe(
      user: string,
      workspace: string,
      task: string,
      listener: () => void,
    ) {
      const id = key(user, workspace);
      let channel = channels.get(id);
      if (!channel) {
        channel = { user, entries: new Map(), scheduled: false };
        channels.set(id, channel);
      }
      let entry = channel.entries.get(task);
      if (!entry) {
        entry = { value: EMPTY_METRICS, listeners: new Set() };
        channel.entries.set(task, entry);
        rebuild(channel, workspace);
      }
      entry.listeners.add(listener);
      const active = channel,
        watched = entry;
      return () => {
        watched.listeners.delete(listener);
        if (watched.listeners.size) return;
        active.entries.delete(task);
        if (active.entries.size) rebuild(active, workspace);
        else {
          active.source?.close();
          clearTimeout(active.watchdog);
          active.source = undefined;
          channels.delete(id);
        }
      };
    },
  };
}

export const metricEvents = metricEventStore(
  undefined,
  (user, workspace, task, rows) =>
    readTaskMessages.replaceMetrics(user, workspace, task, rows),
);
