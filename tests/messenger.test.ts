import test from "node:test";
import assert from "node:assert/strict";
import {
  showMessageTime,
  appendedMessages,
  portableText,
  orcaReplyText,
  quoteText,
  swipeStep,
} from "../src/messenger.ts";

test("time separators respect local dates and the five-minute boundary", () => {
  const at = (h: number, m: number) =>
    new Date(2026, 11, 18, h, m).toISOString();
  assert.equal(showMessageTime(at(10, 0)), true);
  assert.equal(showMessageTime(at(10, 4), at(10, 0)), false);
  assert.equal(showMessageTime(at(10, 5), at(10, 0)), true);
  assert.equal(showMessageTime(at(24, 1), at(23, 59)), true);
  assert.equal(showMessageTime(undefined), false);
});
test("only new arrivals count, ignoring prepend, refresh, and initial load", () => {
  assert.equal(appendedMessages(["a", "b"]), 0);
  assert.equal(appendedMessages(["older", "a", "b"], "b"), 0);
  assert.equal(appendedMessages(["a", "b", "c", "d"], "b"), 2);
  assert.equal(appendedMessages(["x", "y"], "b"), 0);
});
test("forward text without room attachments, preserving draft under multiline quotes", () => {
  assert.equal(
    portableText("详情 ![图片](attachment://a) [文件](attachment://b)"),
    "详情",
  );
  assert.equal(portableText("attachment://example"), "");
  assert.equal(quoteText("a\nb", "已有文字"), "> a\n> b\n\n已有文字");
});
test("horizontal swipe switches image and ignores vertical or incidental movement", () => {
  assert.deepEqual(
    [swipeStep(51, 0), swipeStep(-80, 10), swipeStep(20, 0), swipeStep(62, 50)],
    [-1, 1, 0, 0],
  );
});

test("Orca replies use the selected member's current name and keep quoted mentions out of the address line", () => {
  const quote = {
    botId: "1",
    speaker: "Old",
    text: "Hi\n@other",
    recipientId: "1",
  };
  const members = [
    { id: "1", name: "Orca Review" },
    { id: "2", name: "Other" },
  ];
  const body = "> Hi\n> @other\n\nReply";
  assert.equal(orcaReplyText("Reply", quote), body);
  assert.equal(orcaReplyText("Reply", quote, members), "@Orca Review\n" + body);
  assert.equal(
    orcaReplyText("Reply", { ...quote, recipientId: "2" }, members),
    "@Other\n" + body,
  );
  assert.equal(
    orcaReplyText("Reply", { ...quote, recipientId: "" }, members),
    body,
  );
  assert.equal(orcaReplyText("Reply", quote, []), null);
  assert.equal(
    orcaReplyText("Reply", quote, [{ id: "1", name: "Everyone" }]),
    null,
  );
  assert.equal(
    orcaReplyText("Reply", quote, [
      ...members,
      { id: "3", name: "orca review" },
    ]),
    null,
  );
});
