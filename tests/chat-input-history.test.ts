import test from "node:test";
import assert from "node:assert/strict";
import {
  recallableText,
  stepChatInputHistory,
} from "../src/chat-input-history.ts";

test("Up walks sent inputs and Down restores the original draft", () => {
  let inputs = ["first\nsecond line", "most recent"];
  const source = { scope: "first conversation", read: () => inputs };
  const newest = stepChatInputHistory(null, source, "ArrowUp", "unfinished")!;
  assert.equal(newest.text, "most recent");
  inputs = [...inputs, "arrived during browsing"];
  const oldest = stepChatInputHistory(
    newest.next,
    source,
    "ArrowUp",
    newest.text,
  )!;
  assert.equal(oldest.text, "first\nsecond line");
  assert.equal(
    stepChatInputHistory(oldest.next, source, "ArrowUp", oldest.text)?.text,
    oldest.text,
  );
  const forward = stepChatInputHistory(
    oldest.next,
    source,
    "ArrowDown",
    oldest.text,
  )!;
  assert.equal(forward.text, "most recent");
  assert.deepEqual(
    stepChatInputHistory(forward.next, source, "ArrowDown", forward.text),
    {
      next: null,
      text: "unfinished",
    },
  );
});

test("switching conversation or editing a recalled input ends the previous navigation", () => {
  const source = { scope: "one", read: () => ["only from one"] };
  const first = stepChatInputHistory(null, source, "ArrowUp", "")!;
  const other = { scope: "two", read: () => ["only from two"] };
  assert.equal(
    stepChatInputHistory(first.next, other, "ArrowDown", first.text),
    undefined,
  );
  assert.equal(
    stepChatInputHistory(first.next, source, "ArrowDown", "edited"),
    undefined,
  );
  assert.equal(
    stepChatInputHistory(first.next, other, "ArrowUp", "")?.text,
    "only from two",
  );
});

test("recall keeps text and ordinary links and skips attachment-only messages", () => {
  const attachment =
    "[example](attachment://11111111-1111-4111-8111-111111111111)";
  const mention =
    "[@Lin](mention://agent/22222222-2222-4222-8222-222222222222)";
  assert.equal(
    recallableText(
      `**hello** ${mention} !${attachment}\n[docs](https://example.test)`,
    ),
    "**hello** @Lin \n[docs](https://example.test)",
  );
  const source = { scope: "room", read: () => [mention, attachment, "  "] };
  assert.equal(stepChatInputHistory(null, source, "ArrowUp", "")?.text, "@Lin");
  assert.equal(
    stepChatInputHistory(
      null,
      { ...source, read: () => [attachment] },
      "ArrowUp",
      "draft",
    ),
    undefined,
  );
});
