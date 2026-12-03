import test from "node:test";
import assert from "node:assert/strict";
import { reconcileGroupHistory } from "../src/group-history.ts";
const rows = (start: number, end: number) =>
  Array.from({ length: end - start + 1 }, (_, i) => ({ seq: start + i }));
test("offline bursts beyond fifty rows are filled without losing the middle or changing the older-history cursor", async () => {
  const latest = { messages: rows(34, 83), latest_seq: 83, next_before: 34 };
  const paths: number[][] = [];
  const update = await reconcileGroupHistory(
    latest,
    3,
    async (after, through) => {
      paths.push([after, through]);
      return { messages: rows(after + 1, through), next_after: null };
    },
  );
  assert.equal(
    new Set([...rows(1, 3), ...update.messages].map((r) => r.seq)).size,
    83,
  );
  assert.deepEqual(paths, [[3, 83]]);
  assert.equal(update.cursor, 83);
  assert(!update.catchingUp);
});
test("bounded catch-up resumes from raw cursors even when entire pages contain hidden reports", async () => {
  const latest = {
    messages: rows(951, 1000),
    latest_seq: 1000,
    next_before: 951,
  };
  const read = async (after: number, through: number) => ({
    messages: [] as { seq: number }[],
    next_after: after + 100 < through ? after + 100 : null,
  });
  const first = await reconcileGroupHistory(latest, 0, read);
  assert.equal(first.cursor, 500);
  assert(first.catchingUp);
  assert.equal(first.messages.length, 0);
  const second = await reconcileGroupHistory(latest, first.cursor, read);
  assert.equal(second.cursor, 1000);
  assert(!second.catchingUp);
});
test("failed catch-up does not accept a new tail and stale cursors or out-of-scope rows are rejected", async () => {
  const latest = { messages: rows(51, 100), latest_seq: 100, next_before: 51 };
  await assert.rejects(
    reconcileGroupHistory(latest, 3, async () => {
      throw Error("offline");
    }),
    /offline/,
  );
  await assert.rejects(
    reconcileGroupHistory(latest, 3, async () => ({
      messages: [],
      next_after: 3,
    })),
    /游标/,
  );
  await assert.rejects(
    reconcileGroupHistory(latest, 3, async () => ({
      messages: [{ seq: 101 }],
      next_after: null,
    })),
    /范围/,
  );
  const retried = await reconcileGroupHistory(latest, 3, async () => ({
    messages: rows(4, 100),
    next_after: null,
  }));
  assert.equal(retried.cursor, 100);
});
