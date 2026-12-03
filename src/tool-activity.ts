import { t as translate } from "./i18n.ts";
import type { TaskLog } from "./api";

export interface ActivityRun {
  status?: string;
  started_at?: string | null;
  completed_at?: string | null;
  created_at?: string;
  error?: string | null;
}
export function orderedLogs(rows: TaskLog[]): TaskLog[] {
  return [...new Map(rows.map((row) => [row.seq, row])).values()].sort(
    (a, b) => a.seq - b.seq,
  );
}
// Responses and thinking remain outside the compact command viewport.
export function toolActivity(rows: TaskLog[]) {
  const ordered = orderedLogs(rows);
  const entries = ordered.filter((l) =>
    ["tool_use", "tool_result", "error", "log", "status", "operation"].includes(
      l.type,
    ),
  );
  const calls = ordered.filter((l) => l.type === "tool_use");
  const steps = new Set(calls.map((l) => l.call_id || `seq:${l.seq}`)).size;
  return { entries, steps, latest: entries.slice(-3) };
}
export function activitySummary(log: TaskLog): string {
  const input = log.input || {};
  const value =
    log.type === "tool_use"
      ? (input.cmd ??
        input.command ??
        input.description ??
        input.path ??
        input.file_path ??
        input.url ??
        input.query ??
        input)
      : log.output || log.content || translate("等待日志内容");
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return (
    text.replace(/\s+/g, " ").trim().slice(0, 240) || translate("工具调用")
  );
}
export function activityDuration(
  run: ActivityRun | undefined,
  now: number,
  elapsed?: number,
) {
  if (
    elapsed != null &&
    Number.isFinite(elapsed) &&
    elapsed >= 0 &&
    !isActiveRun(run?.status)
  )
    return formatDuration(elapsed);
  const start = Date.parse(run?.started_at || "");
  const end = run?.completed_at
    ? Date.parse(run.completed_at)
    : isActiveRun(run?.status)
      ? now
      : NaN;
  return Number.isFinite(start) && Number.isFinite(end)
    ? formatDuration(Math.max(0, end - start))
    : translate("耗时待同步");
}
export function isActiveRun(status?: string) {
  return ["running", "in_progress"].includes(status || "");
}
function formatDuration(ms: number) {
  const s = Math.floor(ms / 1000);
  return s === 0
    ? translate("小于1秒")
    : s < 60
      ? translate("{0}秒", [s])
      : s < 3600
        ? translate("{0}分{1}秒", [Math.floor(s / 60), s % 60])
        : translate("{0}小时{1}分", [
            Math.floor(s / 3600),
            Math.floor((s % 3600) / 60),
          ]);
}
