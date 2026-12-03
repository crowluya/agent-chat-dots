export interface AccountAutomation {
  id: string;
  title: string;
  status: string;
  last_run_at: string | null;
  last_run_status: string | null;
  unread: boolean;
}
export interface AccountRun {
  id: string;
  autopilot_id: string;
  status: string;
  triggered_at: string;
  completed_at: string | null;
  issue_id: string | null;
  task_id: string | null;
  source: string;
  text: string;
  title: string;
  available: boolean;
  truncated: boolean;
  revision: string;
  unread: boolean;
}
export interface AccountFeed {
  automations: AccountAutomation[];
  runs: AccountRun[];
  partial: { id: string; status: number }[];
  has_more: boolean;
  next_cursor: string | null;
}
export const EMPTY_ACCOUNT_FEED: AccountFeed = {
  automations: [],
  runs: [],
  partial: [],
  has_more: false,
  next_cursor: null,
};
export function mergeAccountRuns(
  previous: AccountRun[],
  incoming: AccountRun[],
  automations: AccountAutomation[],
  denied: string[] = [],
) {
  const allowed = new Set(automations.map((a) => a.id)),
    blocked = new Set(denied);
  return [
    ...new Map(
      [...previous, ...incoming]
        .filter(
          (r) => allowed.has(r.autopilot_id) && !blocked.has(r.autopilot_id),
        )
        .map((r) => [r.id, r]),
    ).values(),
  ]
    .sort(
      (a, b) =>
        Date.parse(b.triggered_at) - Date.parse(a.triggered_at) ||
        b.id.localeCompare(a.id),
    )
    .slice(0, 200);
}
