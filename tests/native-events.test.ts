import test from "node:test";
import assert from "node:assert/strict";
import { createNativeEvents } from "../src/native-events.ts";
const context = {
  connectionId: "a",
  principalId: "u",
  scopeId: "w",
  generation: "s",
};
test("wire bursts deliver every frame in order without sharing account, connection, workspace or login generations", () => {
  const bus = createNativeEvents(),
    rows: number[] = [],
    other: number[] = [];
  const stop = bus.subscribe(context, (e) => rows.push(Number(e.payload?.seq)));
  for (const c of [
    { ...context, connectionId: "b" },
    { ...context, principalId: "v" },
    { ...context, scopeId: "x" },
    { ...context, generation: "new" },
  ])
    bus.subscribe(c, () => other.push(1));
  for (let i = 0; i < 100; i++)
    bus.publish(context, { type: "task:message", payload: { seq: i } });
  assert.deepEqual(
    rows,
    Array.from({ length: 100 }, (_, i) => i),
  );
  assert.deepEqual(other, []);
  stop();
  bus.publish(context, { type: "task:message", payload: { seq: 100 } });
  assert.equal(rows.length, 100);
});
test("a failing or unsubscribed consumer cannot stop other consumers or replay frames into new subscriptions", () => {
  const bus = createNativeEvents(),
    rows: string[] = [];
  bus.subscribe(context, () => {
    throw Error("consumer stopped");
  });
  const stop = bus.subscribe(context, (e) => rows.push(e.type));
  bus.publish(context, { type: "one" });
  stop();
  bus.publish(context, { type: "between" });
  bus.subscribe(context, (e) => rows.push(e.type));
  bus.publish(context, { type: "two" });
  assert.deepEqual(rows, ["one", "two"]);
});
