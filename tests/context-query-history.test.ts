import test from "node:test";
import assert from "node:assert/strict";
import { contextPresentation } from "../src/context-usage-model.ts";
import {
  appendQuerySnapshot,
  parseQueryHistory,
  compareQuerySnapshots,
  queryHistoryKey,
  type QuerySnapshot,
} from "../src/query-history-model.ts";
const snapshot = (
  id: string,
  days = "30",
  total: number | null = 100,
): QuerySnapshot => ({
  version: 1,
  id,
  kind: "tokens",
  at: "2026-10-22T00:00:00Z",
  params: { days, timezone: "UTC", runtime: "workspace" },
  numbers: { total },
  detail: { daily: [] },
});
test("usage ring keeps unknown capacity unknown and shows true latest occupancy", () => {
  assert.equal(contextPresentation(null).percent, null);
  const v = {
    used_tokens: 123800,
    window_tokens: 300000,
    input_tokens: 122800,
    cache_read_tokens: 30000,
    output_tokens: 1000,
    observed_at: 1,
  };
  const view = contextPresentation(v);
  assert.equal(view.percent?.toFixed(1), "41.3");
  assert.equal(
    view.parts.reduce((a, p) => a + p.tokens, 0),
    123800,
  );
  assert.equal(
    contextPresentation({ ...v, window_tokens: null }).percent,
    null,
  );
  assert.equal(contextPresentation({ ...v, used_tokens: 10 }).parts.length, 0);
});
test("query snapshots retain historical values with bounded storage and reject incomplete records", () => {
  const first = snapshot("old"),
    next = appendQuerySnapshot([first], snapshot("new", "7", 70));
  assert.equal(first.numbers.total, 100);
  assert.equal(next[1].numbers.total, 100);
  assert.equal(parseQueryHistory(JSON.stringify(next)).length, 2);
  assert.equal(parseQueryHistory("{broken").length, 0);
  assert.equal(
    parseQueryHistory(JSON.stringify([{ ...first, numbers: { total: "bad" } }]))
      .length,
    0,
  );
  assert.equal(
    appendQuerySnapshot(
      Array.from({ length: 120 }, (_, i) => snapshot(String(i))),
      snapshot("newest"),
    ).length,
    100,
  );
  assert.throws(() => appendQuerySnapshot([], snapshot("large"), 2), /上限/);
});
test("different actors, workspaces, periods and runtime scopes cannot be silently compared", () => {
  assert.notEqual(queryHistoryKey("a", "w"), queryHistoryKey("b", "w"));
  assert.notEqual(queryHistoryKey("a", "w"), queryHistoryKey("a", "other"));
  assert.equal(compareQuerySnapshots(snapshot("a"), snapshot("b", "7")), null);
  assert.deepEqual(
    compareQuerySnapshots(snapshot("a", "30", 150), snapshot("b", "30", 100)),
    { total: 50 },
  );
  assert.deepEqual(
    compareQuerySnapshots(snapshot("a", "30", 150), snapshot("b", "30", null)),
    { total: null },
  );
  const b = snapshot("b");
  b.params.timezone = "Asia/Shanghai";
  assert.equal(compareQuerySnapshots(snapshot("a"), b), null);
});
