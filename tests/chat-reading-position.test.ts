import test from "node:test";
import assert from "node:assert/strict";
import {
  captureReadingPosition,
  restoreReadingPosition,
} from "../src/chat-reading-position.ts";

const container = (
  top: number,
  rows: { id: string; top: number; bottom: number }[],
) =>
  ({
    scrollTop: 100,
    scrollHeight: 1000,
    scrollTo({ top, behavior }: { top: number; behavior: string }) {
      assert.equal(behavior, "instant");
      this.scrollTop = top;
    },
    getBoundingClientRect: () => ({ top }),
    querySelectorAll: () =>
      rows.map((row) => ({
        dataset: { messageId: row.id },
        getBoundingClientRect: () => row,
      })),
  }) as unknown as HTMLElement;

test("reading restore follows the visible message identity when earlier message heights change", () => {
  const before = container(50, [
    { id: "earlier", top: -100, bottom: 30 },
    { id: "reading", top: 30, bottom: 150 },
  ]);
  const saved = captureReadingPosition(before, false);
  assert.equal(saved.anchor, "reading");
  assert.equal(saved.offset, -20);
  const after = container(50, [{ id: "reading", top: 130, bottom: 250 }]);
  assert.equal(restoreReadingPosition(after, saved), true);
  assert.equal(after.scrollTop, 200);
  // A bounded snapshot that evicted the anchor must not restore to a different message.
  assert.equal(restoreReadingPosition(container(50, []), saved), false);
});

test("following latest restores to the current bottom, independent of an older scroll height", () => {
  const el = container(0, []);
  assert.equal(
    restoreReadingPosition(el, { following: true, offset: 0, scrollTop: 10 }),
    true,
  );
  assert.equal(el.scrollTop, el.scrollHeight);
});
