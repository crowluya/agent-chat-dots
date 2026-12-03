import test from "node:test";
import assert from "node:assert/strict";
import {
  createHistoryCache,
  historyCacheKey,
} from "../src/chat-history-cache.ts";
test("history snapshots isolate actor/workspace/target, expire without refreshing their age, and clear on logout", () => {
  let now = 0;
  const cache = createHistoryCache<string>({ ttl: 100, now: () => now });
  const key = historyCacheKey("u", "w", "direct", "one");
  cache.set(key, "history");
  for (const foreign of [
    historyCacheKey("v", "w", "direct", "one"),
    historyCacheKey("u", "x", "direct", "one"),
    historyCacheKey("u", "w", "group", "one"),
    historyCacheKey("u", "w", "direct", "two"),
  ])
    assert.equal(cache.get(foreign), undefined);
  now = 90;
  assert.equal(cache.get(key), "history");
  now = 100;
  assert.equal(cache.get(key), undefined);
  cache.set(key, "fresh");
  cache.delete(key);
  assert.equal(cache.get(key), undefined);
  cache.set(key, "fresh");
  cache.clear();
  assert.equal(cache.get(key), undefined);
});
test("history memory has independent entry and byte bounds and discards oversized responses", () => {
  const cache = createHistoryCache<string>({ maxEntries: 2, maxBytes: 29 });
  cache.set("a", "a");
  cache.set("b", "b");
  cache.get("a");
  cache.set("c", "c");
  assert.equal(cache.get("b"), undefined);
  cache.set("huge", "x".repeat(100));
  assert.equal(cache.get("huge"), undefined);
  assert.equal(cache.get("a"), "a");
  cache.set("large", "x".repeat(25));
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.get("large"), "x".repeat(25));
});
