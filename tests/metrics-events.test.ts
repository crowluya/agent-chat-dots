import test from "node:test";
import assert from "node:assert/strict";
import { metricEventStore, withMetricSnapshot } from "../src/metrics-events.ts";
import type { TaskLog } from "../src/api.ts";
const metric = (tokens: number): TaskLog => ({
  task_id: "t",
  seq: -1,
  type: "generation_metrics",
  input: { output_tokens: tokens },
});
function fixture() {
  const sources: {
    url: string;
    closed: boolean;
    close(): void;
    onmessage: ((event: { data: string }) => void) | null;
    onerror: (() => void) | null;
  }[] = [];
  const store = metricEventStore((url) => {
    const source = {
      url,
      closed: false,
      close() {
        this.closed = true;
      },
      onmessage: null,
      onerror: null,
    };
    sources.push(source);
    return source;
  });
  return {
    store,
    sources,
    send(index: number, frame: unknown) {
      sources[index].onmessage?.({ data: JSON.stringify(frame) });
    },
  };
}
test("cards share one scoped stream, replace snapshots, and reject stale sources after membership changes", async () => {
  const { store, sources, send } = fixture();
  let changes = 0;
  const a = store.subscribe("u", "w", "t", () => changes++);
  const b = store.subscribe("u", "w", "t", () => changes++);
  const c = store.subscribe("u", "w", "other", () => {});
  await Promise.resolve();
  assert.equal(sources.length, 1);
  assert.deepEqual(
    new URL(sources[0].url, "http://app").searchParams.getAll("task_id"),
    ["t", "other"],
  );
  send(0, { type: "metrics:snapshot", task_id: "t", rows: [metric(100)] });
  assert.equal(store.get("u", "w", "t").rows![0].input?.output_tokens, 100);
  assert(changes >= 2);
  assert.equal(store.get("other-user", "w", "t").rows, null);
  assert.equal(store.get("u", "other-workspace", "t").rows, null);
  send(0, { type: "metrics:snapshot", task_id: "unsubscribed", rows: [] });
  assert.equal(store.get("u", "w", "unsubscribed").rows, null);
  c();
  await Promise.resolve();
  assert(sources[0].closed);
  send(1, { type: "metrics:snapshot", task_id: "t", rows: [metric(200)] });
  send(0, { type: "metrics:snapshot", task_id: "t", rows: [metric(50)] });
  assert.equal(store.get("u", "w", "t").rows![0].input?.output_tokens, 200);
  a();
  assert(!sources[1].closed);
  b();
  assert(sources[1].closed);
  assert.equal(store.get("u", "w", "t").rows, null);
});
test("push beats slow REST, removals and revocations clear metrics, and reconnect replaces them", async () => {
  const { store, sources, send } = fixture();
  const stop = store.subscribe("u", "w", "t", () => {});
  await Promise.resolve();
  const rest = [metric(10)];
  send(0, { type: "metrics:snapshot", task_id: "t", rows: [metric(200)] });
  assert.equal(
    withMetricSnapshot(rest, store.get("u", "w", "t"))[0].input?.output_tokens,
    200,
  );
  send(0, { type: "metrics:snapshot", task_id: "t", rows: [] });
  assert.deepEqual(withMetricSnapshot(rest, store.get("u", "w", "t")), []);
  sources[0].onerror?.();
  assert.equal(store.get("u", "w", "t").connected, false);
  assert.deepEqual(withMetricSnapshot(rest, store.get("u", "w", "t")), rest);
  send(0, { type: "metrics:revoked", task_id: "t" });
  sources[0].onerror?.();
  assert.deepEqual(withMetricSnapshot(rest, store.get("u", "w", "t")), []);
  send(0, { type: "metrics:snapshot", task_id: "t", rows: [metric(300)] });
  assert.equal(store.get("u", "w", "t").revoked, false);
  send(0, {
    type: "metrics:snapshot",
    task_id: "t",
    rows: [{ ...metric(400), task_id: "foreign" }],
  });
  assert.deepEqual(withMetricSnapshot(rest, store.get("u", "w", "t")), []);
  stop();
});

test("silent streams reconnect, subscriptions are bounded, and distinct workspaces stay isolated", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { store, sources, send } = fixture();
  const stops = Array.from({ length: 17 }, (_, i) =>
    store.subscribe("u", "w", `t${i}`, () => {}),
  );
  const other = store.subscribe("u", "other", "t0", () => {});
  await Promise.resolve();
  assert.equal(sources.length, 2);
  assert.equal(
    new URL(sources[0].url, "http://app").searchParams.getAll("task_id").length,
    16,
  );
  assert.equal(store.get("u", "w", "t16").connected, false);
  send(0, { type: "metrics:snapshot", task_id: "t0", rows: [] });
  assert.equal(store.get("u", "other", "t0").connected, false);
  t.mock.timers.tick(45000);
  await Promise.resolve();
  assert(sources[0].closed);
  assert.equal(store.get("u", "w", "t0").connected, false);
  assert.equal(sources.length, 4);
  stops.forEach((stop) => stop());
  other();
});
