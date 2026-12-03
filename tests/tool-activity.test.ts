import { test } from "node:test";
import assert from "node:assert/strict";
import {
  activityDuration,
  activitySummary,
  orderedLogs,
  toolActivity,
} from "../src/tool-activity.ts";
import type { TaskLog } from "../src/api.ts";
const row = (seq: number, type: string, rest = {}): TaskLog => ({
  task_id: "task",
  seq,
  type,
  ...rest,
});
test("replayed and reordered events preserve latest three operation logs without hiding feedback", () => {
  const logs = [
    row(4, "tool_result", { output: "four" }),
    row(1, "tool_use", { call_id: "a", input: { cmd: "printf one" } }),
    row(2, "text", { content: "full feedback" }),
    row(3, "tool_use", { call_id: "b" }),
    row(1, "tool_use", { call_id: "a", input: { cmd: "printf one updated" } }),
    row(5, "error", { content: "failure" }),
    row(6, "tool_use", { call_id: "c" }),
  ];
  const model = toolActivity(logs);
  assert.equal(model.steps, 3);
  assert.deepEqual(
    model.latest.map((l) => l.seq),
    [4, 5, 6],
  );
  assert.equal(
    orderedLogs(logs).find((l) => l.type === "text")?.content,
    "full feedback",
  );
  assert.equal(activitySummary(model.entries[0]), "printf one updated");
});
test("step count counts calls rather than results, including repeated native call ids", () => {
  assert.equal(
    toolActivity([
      row(1, "tool_use", { call_id: "a" }),
      row(2, "tool_use", { call_id: "a" }),
      row(3, "tool_result", { call_id: "a" }),
      row(4, "tool_use"),
    ]).steps,
    2,
  );
  assert.equal(
    toolActivity([row(1, "text"), row(2, "thinking")]).entries.length,
    0,
  );
});
test("duration excludes queue time, ticks only while active and freezes on terminal states", () => {
  const start = "2026-10-19T00:01:00Z",
    now = Date.parse("2026-10-19T00:02:05Z");
  assert.equal(
    activityDuration(
      {
        status: "running",
        started_at: start,
        created_at: "2026-10-19T00:00:00Z",
      },
      now,
    ),
    "1分5秒",
  );
  assert.equal(
    activityDuration({ status: "dispatched", created_at: start }, now),
    "耗时待同步",
  );
  assert.equal(
    activityDuration({ status: "queued", created_at: start }, now),
    "耗时待同步",
  );
  assert.equal(
    activityDuration(
      {
        status: "completed",
        started_at: start,
        completed_at: "2026-10-19T00:01:04Z",
      },
      now,
    ),
    "4秒",
  );
  assert.equal(
    activityDuration({ status: "failed", started_at: start }, now),
    "耗时待同步",
  );
  assert.equal(activityDuration({ status: "completed" }, now, 2800), "2秒");
});
