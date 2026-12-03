import { test } from "node:test";
import assert from "node:assert/strict";
import { readSequence } from "../src/read-sequence.ts";

function reader() {
  const sequence = readSequence();
  let visible = "";
  function request() {
    const ticket = sequence.start();
    let complete!: (value: string) => void;
    let fail!: (error: Error) => void;
    const done = new Promise<string>((resolve, reject) => {
      complete = resolve;
      fail = reject;
    }).then((value) => {
      if (sequence.accept(ticket)) visible = value;
    });
    return { complete, fail, done };
  }
  return { sequence, request, visible: () => visible };
}

test("polling faster than reads still renders each completed snapshot", async () => {
  const r = reader();
  const first = r.request();
  const second = r.request();
  first.complete("history");
  await first.done;
  assert.equal(r.visible(), "history");
  const third = r.request();
  second.complete("reply started");
  await second.done;
  assert.equal(r.visible(), "reply started");
  third.complete("reply complete");
  await third.done;
  assert.equal(r.visible(), "reply complete");
});

test("a late old response cannot roll back a newer displayed snapshot", async () => {
  const r = reader();
  const older = r.request();
  const newer = r.request();
  newer.complete("complete");
  await newer.done;
  older.complete("still running");
  await older.done;
  assert.equal(r.visible(), "complete");
});

test("a newer failed refresh does not suppress an available earlier read", async () => {
  const r = reader();
  const older = r.request();
  const newer = r.request();
  newer.fail(new Error("network offline"));
  await assert.rejects(newer.done, /offline/);
  older.complete("saved reply");
  await older.done;
  assert.equal(r.visible(), "saved reply");
});

test("confirmed delivery fences pre-send reads without starving subsequent polling", async () => {
  const r = reader();
  const beforeSend = r.request();
  r.sequence.invalidate();
  const afterSend = r.request();
  const poll = r.request();
  afterSend.complete("acknowledged message");
  await afterSend.done;
  beforeSend.complete("empty chat");
  await beforeSend.done;
  assert.equal(r.visible(), "acknowledged message");
  poll.complete("agent reply");
  await poll.done;
  assert.equal(r.visible(), "agent reply");
});

test("late queue and draft reads remain current after history arrives, but cannot cross a confirmed mutation", () => {
  const sequence = readSequence();
  const stateRead = sequence.start();
  const history = sequence.start();
  assert.equal(sequence.accept(history), true);
  assert.equal(sequence.valid(stateRead), true);
  sequence.invalidate();
  assert.equal(sequence.valid(stateRead), false);
  assert.equal(sequence.valid(sequence.start()), true);
});
