import test from "node:test";
import assert from "node:assert/strict";
import {
  mergeAccountRuns,
  type AccountRun,
  type AccountAutomation,
} from "../src/autopilot-account-model.ts";
const a = { id: "a" } as AccountAutomation,
  b = { id: "b" } as AccountAutomation;
const r = (id: string, autopilot_id: string, status = "completed") =>
  ({
    id,
    autopilot_id,
    status,
    triggered_at: "2026-10-23T00:00:00Z",
  }) as AccountRun;
test("feed updates deduplicate runs and drop removed or denied sources", () => {
  assert.deepEqual(
    mergeAccountRuns([r("1", "a"), r("2", "b")], [r("1", "a", "failed")], [a]),
    [r("1", "a", "failed")],
  );
  assert.deepEqual(
    mergeAccountRuns([r("1", "a"), r("2", "b")], [], [a, b], ["a"]),
    [r("2", "b")],
  );
});
