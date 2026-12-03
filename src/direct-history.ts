import { t as translate } from "./i18n.ts";
import {
  mergeMessages,
  type ChatMessage,
  type Cursor,
  type MessagePage,
} from "./api.ts";
// Native v0.4.29 supports backward pagination only. Bridge a missed tail until
// it overlaps the known window; do not invent an unsupported after cursor.
export async function reconcileDirectHistory(
  latest: MessagePage,
  known: ChatMessage[],
  before: (cursor: Cursor) => Promise<MessagePage>,
  maxPages = 5,
) {
  if (!known.length || !latest.has_more || !latest.messages.length)
    return { page: latest, reset: false };
  const ids = new Set(known.map((m) => m.id)),
    visited = new Set<string>();
  let page = latest,
    rows = latest.messages;
  for (let n = 0; !rows.some((m) => ids.has(m.id)) && page.has_more; n++) {
    if (n >= maxPages) return { page: latest, reset: true };
    const cursor = page.next_cursor;
    if (!cursor || visited.has(JSON.stringify(cursor)))
      throw Error(translate("聊天记录分页游标未推进，请重试。"));
    visited.add(JSON.stringify(cursor));
    page = await before(cursor);
    rows = mergeMessages(page.messages, rows);
  }
  return { page: { ...page, messages: rows }, reset: false };
}

// Keep unconfirmed live frames received while this REST read was in flight.
// They must remain distinct from the contiguous, server-confirmed baseline.
export function directConfirmed(
  snapshot: import("./chat-session-cache.ts").DirectHistorySnapshot | undefined,
) {
  if (!snapshot) return [];
  return snapshot.confirmedIds
    ? snapshot.messages.filter((m) => snapshot.confirmedIds!.includes(m.id))
    : snapshot.messages;
}
export function applyDirectPage(
  previous: import("./chat-session-cache.ts").DirectHistorySnapshot,
  id: string,
  page: MessagePage,
  reset = false,
): import("./chat-session-cache.ts").DirectHistorySnapshot {
  const first = page.messages[0],
    last = page.messages.at(-1),
    ids = new Set(page.messages.map((m) => m.id));
  const pending = previous.confirmedIds
    ? previous.messages.filter(
        (m) =>
          !previous.confirmedIds!.includes(m.id) &&
          !ids.has(m.id) &&
          (!last || m.created_at >= last.created_at),
      )
    : [];
  const kept =
    !reset && page.has_more && first
      ? previous.messages.filter((m) => m.created_at <= first.created_at)
      : [];
  const messages = mergeMessages(kept, page.messages, pending);
  let cursor =
    !page.has_more || reset || !Object.hasOwn(previous.cursors, id)
      ? page.has_more
        ? page.next_cursor || null
        : null
      : previous.cursors[id];
  // A shared background tail can advance its cursor before the visible
  // window finishes bridging. Page from the oldest retained row in that case.
  if (
    cursor &&
    messages[0] &&
    (cursor.created_at > messages[0].created_at ||
      messages.findIndex((m) => m.id === cursor!.id) > 0)
  )
    cursor = { id: messages[0].id, created_at: messages[0].created_at };
  const pendingIds = new Set(pending.map((m) => m.id));
  return {
    messages,
    cursors: { ...previous.cursors, [id]: cursor },
    ...(pending.length
      ? {
          confirmedIds: messages
            .filter((m) => !pendingIds.has(m.id))
            .map((m) => m.id),
        }
      : {}),
  };
}
