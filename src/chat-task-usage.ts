import { usageFields } from "./usage-date-range.ts";

const tokenFields = [
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
] as const satisfies (typeof usageFields)[number][];
type TokenTotals = Record<(typeof tokenFields)[number], number>;

export function replyTokenTotals(usage: unknown): TokenTotals | null {
  if (!Array.isArray(usage) || usage.length === 0) return null;
  const totals: TokenTotals = {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
  };
  for (const row of usage) {
    for (const field of tokenFields) {
      const value = row?.[field];
      if (!Number.isSafeInteger(value) || value < 0) return null;
      totals[field] += value;
      if (!Number.isSafeInteger(totals[field])) return null;
    }
  }
  return totals;
}

export const chatTaskPageSize = 50;

export function chatTaskUsageEndpoint(agent: string) {
  return `/api/agents/${encodeURIComponent(agent)}/tasks?limit=${chatTaskPageSize}&include_usage=true`;
}

type TaskIdentity = { id: string; created_at: string };

export async function readOlderChatTask<T extends TaskIdentity>(
  read: (path: string) => Promise<T[]>,
  endpoint: string,
  taskID: string,
  oldest: TaskIdentity,
  replyDate: string,
): Promise<T | null> {
  const afterReply = Date.parse(replyDate) + 1;
  // Start near the reply when it predates the latest page. A long task can
  // start earlier than its reply, so keep paging until the exact task matches.
  let before =
    afterReply < Date.parse(oldest.created_at)
      ? new Date(afterReply).toISOString() +
        "|ffffffff-ffff-ffff-ffff-ffffffffffff"
      : oldest.created_at + "|" + oldest.id;
  while (true) {
    const page = await read(endpoint + "&before=" + encodeURIComponent(before));
    const match = page.find((task) => task.id === taskID);
    if (match) return match;
    if (page.length < chatTaskPageSize) return null;
    const last = page.at(-1)!;
    const next = last.created_at + "|" + last.id;
    if (next === before) return null;
    before = next;
  }
}
