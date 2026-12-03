import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequestScheduler } from "../src/request-scheduler.ts";

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};
test("hundreds of historical reads cannot consume the slots reserved for history or uploads", async () => {
  const scheduler = createRequestScheduler();
  const gate = deferred();
  let active = 0,
    peak = 0,
    started = 0;
  const jobs = Array.from({ length: 240 }, () =>
    scheduler.run(
      async () => {
        active++;
        peak = Math.max(peak, active);
        started++;
        await gate.promise;
        active--;
      },
      { priority: "background" },
    ),
  );
  assert.equal(started, 2);
  let foreground = false;
  await scheduler.run(async () => {
    foreground = true;
  });
  assert.equal(foreground, true);
  assert.equal(started, 2);
  gate.resolve();
  await Promise.all(jobs);
  assert.equal(peak, 2);
});

test("queued navigation cancellation never starts an obsolete request and foreground jumps the queue", async () => {
  const scheduler = createRequestScheduler({ max: 1, background: 1 });
  const gate = deferred(),
    controller = new AbortController();
  const order: string[] = [];
  const first = scheduler.run(async () => {
    await gate.promise;
  });
  const cancelled = scheduler.run(
    async () => {
      throw Error("obsolete request started");
    },
    { signal: controller.signal },
  );
  const rejected = assert.rejects(cancelled, { name: "AbortError" });
  controller.abort();
  const bg = scheduler.run(
    async () => {
      order.push("background");
    },
    { priority: "background" },
  );
  const fg = scheduler.run(async () => {
    order.push("history");
  });
  gate.resolve();
  await Promise.all([first, rejected, bg, fg]);
  assert.deepEqual(order, ["history", "background"]);
});
