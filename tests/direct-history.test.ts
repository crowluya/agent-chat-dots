import test from "node:test";
import assert from "node:assert/strict";
import { reconcileDirectHistory } from "../src/direct-history.ts";
import type { ChatMessage, MessagePage } from "../src/api.ts";
const rows = (a: number, b: number) =>
  Array.from(
    { length: Math.max(0, b - a + 1) },
    (_, i) =>
      ({
        id: String(a + i),
        chat_session_id: "s",
        role: "user",
        content: String(a + i),
        created_at: `2026-10-22T00:00:00.${String(a + i).padStart(9, "0")}Z`,
      }) as ChatMessage,
  );
const page = (a: number, b: number, more = true): MessagePage => ({
  messages: rows(a, b),
  has_more: more,
  limit: 20,
  next_cursor: more
    ? { id: String(a), created_at: rows(a, a)[0].created_at }
    : undefined,
});
test("warm overlapping tails read once, while missed native history fills the middle by backward cursor without full-history reads", async () => {
  let calls = 0;
  const unchanged = await reconcileDirectHistory(
    page(81, 100),
    rows(31, 100),
    async () => {
      calls++;
      throw Error("unnecessary");
    },
  );
  assert.equal(calls, 0);
  assert.equal(unchanged.page.messages.length, 20);
  const filled = await reconcileDirectHistory(
    page(81, 100),
    rows(1, 3),
    async (c) => {
      calls++;
      return c.id === "81" ? page(31, 80) : page(1, 30, false);
    },
  );
  assert.equal(calls, 2);
  assert.equal(filled.page.messages.length, 100);
  assert.equal(filled.page.messages[0].id, "1");
  assert(!filled.reset);
});
test("a bounded large gap resets to a contiguous newest window so older pagination cannot skip the missing middle", async () => {
  const latest = page(81, 100);
  const result = await reconcileDirectHistory(
    latest,
    rows(1, 3),
    async () => page(31, 80),
    1,
  );
  assert(result.reset);
  assert.strictEqual(result.page, latest);
  assert.equal(result.page.next_cursor?.id, "81");
  await assert.rejects(
    reconcileDirectHistory(latest, rows(1, 3), async () => latest),
    /游标/,
  );
  await assert.rejects(
    reconcileDirectHistory(latest, rows(1, 3), async () => {
      throw Error("offline");
    }),
    /offline/,
  );
});
