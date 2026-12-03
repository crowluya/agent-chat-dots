import { t as translate } from "./i18n.ts";
export type GroupHistoryPage<T extends { seq: number }> = {
  messages: T[];
  latest_seq?: number;
  next_after?: number | null;
  next_before?: number | null;
};

// Reconcile a fixed server high-water mark before accepting a newer tail.
// Sequence numbers may have gaps because they are shared across rooms and
// permission-filtered reports. Only the server's forward cursor advances us.
export async function reconcileGroupHistory<T extends { seq: number }>(
  latest: GroupHistoryPage<T>,
  cursor: number | null,
  forward: (after: number, through: number) => Promise<GroupHistoryPage<T>>,
  maxPages = 5,
) {
  const boundary =
    latest.latest_seq ?? latest.messages.at(-1)?.seq ?? cursor ?? 0;
  if (
    cursor === null ||
    boundary <= cursor ||
    !latest.next_before ||
    latest.messages.some((row) => row.seq <= cursor)
  )
    return {
      messages: latest.messages,
      cursor: Math.max(cursor ?? 0, boundary),
      catchingUp: false,
    };
  const messages: T[] = [];
  let after = cursor;
  for (let n = 0; n < maxPages; n++) {
    const page = await forward(after, boundary);
    if (
      page.messages.some(
        (row) =>
          !Number.isSafeInteger(row.seq) ||
          row.seq <= after ||
          row.seq > boundary,
      )
    )
      throw Error(translate("群消息补齐范围无效，请重试"));
    messages.push(...page.messages);
    if (page.next_after == null)
      return {
        messages: [...latest.messages, ...messages],
        cursor: boundary,
        catchingUp: false,
      };
    if (
      !Number.isSafeInteger(page.next_after) ||
      page.next_after <= after ||
      page.next_after > boundary
    )
      throw Error(translate("群消息补齐游标未推进，请重试"));
    after = page.next_after;
  }
  return {
    messages: [
      ...latest.messages.filter((row) => row.seq <= after),
      ...messages,
    ],
    cursor: after,
    catchingUp: true,
  };
}
