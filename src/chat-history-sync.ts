import { applyDirectPage } from "./direct-history.ts";
import { type ChatSession, type Group, type MessagePage } from "./api.ts";
import type { ChatSessionCache } from "./chat-session-cache.ts";
import {
  historyCacheKey,
  HISTORY_FIRST_PAGE,
  HISTORY_CACHE_ROWS,
} from "./chat-history-cache.ts";
import type { GroupHistorySnapshot } from "./issue-group-room.tsx";

export const CHAT_SYNC_ROOMS = 128;
export const CHAT_SYNC_CONCURRENCY = 2;
const FRESH_MS = 60_000;
type Target = {
  kind: "direct" | "group";
  id: string;
  version: string;
  unread: boolean;
  at: number;
};
type Read = <T>(
  path: string,
  workspace: string,
  init: { signal: AbortSignal; requestPriority: "background" },
) => Promise<T>;

// One controller per confirmed login/workspace. It reads only; acknowledgements,
// agent dispatch and attachment downloads belong to the visible conversation.
export function createChatHistorySync({
  cache,
  principal,
  workspace,
  read,
  current,
  now = Date.now,
  pages,
}: {
  cache: ChatSessionCache;
  principal: string;
  workspace: string;
  read: Read;
  current: () => boolean;
  now?: () => number;
  pages?: {
    read: <T>(
      path: string,
      workspace: string,
      signal: AbortSignal,
      priority: "background",
    ) => Promise<T>;
  };
}) {
  let stopped = false,
    visible = true,
    foreground = "",
    targets: Target[] = [];
  let lists:
    { controller: AbortController; promise: Promise<void> } | undefined;
  const running = new Map<string, AbortController>();
  const state = new Map<
    string,
    {
      version?: string;
      at: number;
      attempted: number;
      retry: number;
      failures: number;
      dirty: number;
    }
  >();
  const keyOf = (t: Pick<Target, "kind" | "id">) => `${t.kind}:${t.id}`;
  const cacheKey = (t: Pick<Target, "kind" | "id">) =>
    historyCacheKey(principal, workspace, t.kind, t.id);
  const alive = () => !stopped && visible && current();
  const getState = (key: string) => {
    let row = state.get(key);
    if (!row) {
      row = { at: 0, attempted: -Infinity, retry: 0, failures: 0, dirty: 0 };
      state.set(key, row);
    }
    return row;
  };
  const purge = (target: Pick<Target, "kind" | "id">) => {
    const key = cacheKey(target);
    cache[target.kind].delete(key);
    cache.positions.delete(key);
    cache.reads.delete(target.kind === "direct" ? target.id : key);
  };
  const terminal = (e: unknown) =>
    !!e &&
    typeof e === "object" &&
    "status" in e &&
    [401, 403, 404, 410].includes(Number(e.status));
  const request = <T>(path: string, controller: AbortController) =>
    pages && /(?:messages\/page|conversation)\?limit=20$/.test(path)
      ? pages.read<T>(path, workspace, controller.signal, "background")
      : read<T>(path, workspace, {
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(65000),
          ]),
          requestPriority: "background",
        });
  const pump = () => {
    if (!alive()) return;
    const rank = (target: Target) => {
      const row = state.get(keyOf(target));
      return row?.version === undefined
        ? 0
        : row.dirty || row.version !== target.version
          ? 1
          : 2;
    };
    // Complete the first pass even when a slow/large workspace takes longer
    // than the freshness interval. Old hot rooms must not starve unseen rooms.
    const ordered = [...targets].sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (state.get(keyOf(a))?.at || 0) - (state.get(keyOf(b))?.at || 0),
    );
    for (const target of ordered) {
      if (running.size >= CHAT_SYNC_CONCURRENCY) break;
      const key = keyOf(target),
        row = getState(key);
      if (
        key === foreground ||
        running.has(key) ||
        now() < row.retry ||
        now() - row.attempted < 3000
      )
        continue;
      if (
        row.version === target.version &&
        !row.dirty &&
        now() - row.at < FRESH_MS
      )
        continue;
      const controller = new AbortController(),
        version = target.version,
        dirty = row.dirty;
      const bucket = cache[target.kind],
        previous = bucket.get(cacheKey(target));
      row.attempted = now();
      running.set(key, controller);
      void (async () => {
        try {
          if (target.kind === "direct") {
            const page = await request<MessagePage>(
              `/api/chat/sessions/${encodeURIComponent(target.id)}/messages/page?limit=${HISTORY_FIRST_PAGE}`,
              controller,
            );
            if (!alive() || controller.signal.aborted) return;
            if (
              !Array.isArray(page.messages) ||
              page.messages.some((m) => m.chat_session_id !== target.id)
            )
              throw Error("Invalid direct history page");
            // A background tail replaces only the exact snapshot it started from.
            // Never join disjoint windows or overwrite a newer foreground update.
            if (bucket.get(cacheKey(target)) === previous) {
              const old = cache.direct.get(cacheKey(target));
              const ids = new Set(page.messages.map((m) => m.id));
              const overlap = old?.messages.some(
                (m) =>
                  ids.has(m.id) &&
                  (!old.confirmedIds || old.confirmedIds.includes(m.id)),
              );
              const update = applyDirectPage(
                old || { messages: [], cursors: {} },
                target.id,
                page,
                !!old && !overlap,
              );
              const messages = update.messages.slice(-HISTORY_CACHE_ROWS);
              const cursors = { ...update.cursors };
              if (messages.length < update.messages.length)
                cursors[target.id] = {
                  id: messages[0].id,
                  created_at: messages[0].created_at,
                };
              cache.direct.set(
                cacheKey(target),
                { ...update, messages, cursors },
                "sync",
              );
            }
          } else {
            const page = await request<GroupHistorySnapshot["page"]>(
              `/app/groups/${encodeURIComponent(target.id)}/conversation?limit=${HISTORY_FIRST_PAGE}`,
              controller,
            );
            if (!alive() || controller.signal.aborted) return;
            if (
              !Array.isArray(page.messages) ||
              !Array.isArray(page.turns) ||
              (page.group?.id && page.group.id !== target.id)
            )
              throw Error("Invalid group history page");
            if (bucket.get(cacheKey(target)) === previous) {
              const old = cache.group.get(cacheKey(target)),
                first = page.messages[0];
              const retained =
                old &&
                first &&
                page.next_before &&
                page.messages.some((m) => m.seq <= (old.cursor ?? -1)) &&
                (page.latest_seq ?? Infinity) >= (old.cursor ?? 0)
                  ? old.messages.filter((m) => m.seq < first.seq)
                  : [];
              const all = [...retained, ...page.messages],
                messages = all.slice(-HISTORY_CACHE_ROWS);
              cache.group.set(
                cacheKey(target),
                {
                  page,
                  messages,
                  more:
                    messages.length < all.length
                      ? messages[0].seq
                      : retained.length
                        ? old!.more
                        : (page.next_before ?? null),
                  cursor: page.latest_seq ?? page.messages.at(-1)?.seq ?? 0,
                },
                "sync",
              );
            }
          }
          row.version = version;
          row.at = now();
          row.failures = 0;
          row.retry = 0;
          if (row.dirty === dirty) row.dirty = 0;
        } catch (e) {
          if (!alive() || controller.signal.aborted) return;
          if (terminal(e)) purge(target);
          row.failures++;
          row.retry =
            now() +
            (terminal(e)
              ? FRESH_MS
              : Math.min(FRESH_MS, 3000 * 2 ** Math.min(row.failures, 4)));
        } finally {
          if (running.get(key) === controller) running.delete(key);
          pump();
        }
      })();
    }
  };
  const select = () => {
    const direct = (cache.sessions.get("list") || []).filter(
      (s) => s.status !== "archived",
    );
    const groups = (cache.groups.get("list") || []).filter(
      (g) => g.status !== "archived",
    );
    const sorted = (rows: Target[]) =>
      rows
        .sort(
          (a, b) =>
            Number(b.unread) - Number(a.unread) ||
            b.at - a.at ||
            a.id.localeCompare(b.id),
        )
        .slice(0, CHAT_SYNC_ROOMS);
    targets = [
      ...sorted(
        direct.map((s) => ({
          kind: "direct" as const,
          id: s.id,
          version: JSON.stringify([
            s.updated_at,
            s.last_message,
            s.unread_count,
          ]),
          unread: !!s.has_unread || s.unread_count > 0,
          at: Date.parse(s.last_message?.created_at || s.updated_at) || 0,
        })),
      ),
      ...sorted(
        groups.map((g) => ({
          kind: "group" as const,
          id: g.id,
          version: JSON.stringify([
            g.revision,
            g.last_message,
            g.unread_count,
            g.issue_state,
          ]),
          unread: !!g.unread_count,
          at: Date.parse(g.last_message?.created_at || "") || 0,
        })),
      ),
    ].sort(
      (a, b) =>
        Number(b.unread) - Number(a.unread) ||
        b.at - a.at ||
        a.id.localeCompare(b.id),
    );
    const selected = new Set(targets.map(keyOf));
    for (const [key, controller] of running)
      if (!selected.has(key)) controller.abort();
    for (const key of state.keys()) if (!selected.has(key)) state.delete(key);
    pump();
  };
  const refresh = (): Promise<void> => {
    if (!alive()) return Promise.resolve();
    if (lists && !lists.controller.signal.aborted) return lists.promise;
    const controller = new AbortController();
    const previousSessions = cache.sessions.get("list"),
      previousGroups = cache.groups.get("list");
    const promise = Promise.allSettled([
      request<ChatSession[]>("/api/chat/sessions?status=all", controller)
        .then((rows) => {
          if (!alive() || controller.signal.aborted) return;
          if (cache.sessions.get("list") !== previousSessions) {
            return;
          }
          if (!Array.isArray(rows)) throw Error("Invalid sessions");
          const ids = new Set(rows.map((r) => r.id));
          for (const old of cache.sessions.get("list") || [])
            if (!ids.has(old.id)) purge({ kind: "direct", id: old.id });
          cache.sessions.set("list", rows);
        })
        .catch((e) => {
          if (
            alive() &&
            !controller.signal.aborted &&
            terminal(e) &&
            cache.sessions.get("list") === previousSessions
          ) {
            for (const old of cache.sessions.get("list") || [])
              purge({ kind: "direct", id: old.id });
            cache.sessions.delete("list");
          }
        }),
      request<Group[]>("/app/groups", controller)
        .then((rows) => {
          if (!alive() || controller.signal.aborted) return;
          if (cache.groups.get("list") !== previousGroups) {
            return;
          }
          if (!Array.isArray(rows)) throw Error("Invalid groups");
          const ids = new Set(rows.map((r) => r.id));
          for (const old of cache.groups.get("list") || [])
            if (!ids.has(old.id)) purge({ kind: "group", id: old.id });
          cache.groups.set("list", rows);
        })
        .catch((e) => {
          if (
            alive() &&
            !controller.signal.aborted &&
            terminal(e) &&
            cache.groups.get("list") === previousGroups
          ) {
            for (const old of cache.groups.get("list") || [])
              purge({ kind: "group", id: old.id });
            cache.groups.delete("list");
          }
        }),
    ])
      .then(() => {
        if (alive() && !controller.signal.aborted) select();
      })
      .finally(() => {
        if (lists?.controller === controller) lists = undefined;
      });
    lists = { controller, promise };
    return promise;
  };
  return {
    refresh,
    tick: select,
    invalidate(kind: "direct" | "group", id: string) {
      getState(`${kind}:${id}`).dirty++;
      pump();
    },
    foreground(key: string) {
      foreground = key;
      // Keep the in-flight read: the visible room joins/promotes it.
      pump();
    },
    visible(value: boolean) {
      visible = value;
      if (!value) {
        lists?.controller.abort();
        for (const c of running.values()) c.abort();
      } else {
        void refresh();
        pump();
      }
    },
    stop() {
      stopped = true;
      lists?.controller.abort();
      for (const c of running.values()) c.abort();
    },
  };
}
