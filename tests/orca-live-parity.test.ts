import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyOrcaRoomFrame,
  mergePartialOrcaGroup,
  type OrcaRoomSnapshot,
} from "../src/orca-chat-model.ts";
import {
  unconfirmedOrcaSends,
  withOrcaSends,
  type OrcaSend,
} from "../src/orca-outbox.ts";
import { orcaRoomDelta } from "../server/providers/orca/room-delta.mjs";

test("Orca transfers appended text incrementally and refuses offsets from stale frames", () => {
  const row = {
    id: "m",
    role: "assistant" as const,
    author: "Agent",
    text: "先😀",
    createdAt: "2026-11-29T16:02:01.000Z",
    streaming: true,
  };
  const first: OrcaRoomSnapshot = {
    title: "QA",
    messages: [row],
    working: true,
    needsAttention: false,
  };
  const live = { ...first, messages: [{ ...row, text: row.text + "随后" }] };
  const patch = orcaRoomDelta(first, live);
  assert.deepEqual(patch?.changes, [{ id: "m", from: 3, append: "随后" }]);
  assert.deepEqual(applyOrcaRoomFrame(first, patch), live);
  assert.equal(applyOrcaRoomFrame(live, patch), undefined);
  const done = { ...live, working: false, messages: [] };
  assert.deepEqual(applyOrcaRoomFrame(live, orcaRoomDelta(live, done)), done);
});

test("Orca adds and clears thinking over SSE without changing chat history", () => {
  const room: OrcaRoomSnapshot = {
    title: "QA",
    messages: [{ id: "owner", role: "user", author: "", text: "hello" }],
    working: false,
    needsAttention: false,
  };
  const waiting = {
    ...room,
    working: true,
    thinking: [{ id: "op", author: "Agent" }],
  };
  const current = applyOrcaRoomFrame(room, orcaRoomDelta(room, waiting));
  assert.deepEqual(current, waiting);
  const final = applyOrcaRoomFrame(current, orcaRoomDelta(waiting, room));
  assert.equal(final?.thinking, undefined);
  assert.deepEqual(final?.messages, room.messages);
});

test("Orca local echo reconciles with native queue and queued dispatch after refresh", () => {
  const send: OrcaSend = {
    requestId: "op",
    id: "orca:op",
    phase: "accepted",
    text: "hello",
  };
  const original: OrcaRoomSnapshot = {
    title: "QA",
    messages: [],
    working: true,
    needsAttention: false,
  };
  assert.equal(withOrcaSends([], [send])[0].local?.phase, "accepted");
  assert.equal(withOrcaSends([], [send])[0].createdAt, undefined);
  const submittedAt = "2026-11-29T16:02:01.000Z";
  const requestId = Date.parse(submittedAt) + "-" + "a".repeat(32);
  const submitted = { ...send, requestId, id: "orca:" + requestId };
  assert.equal(withOrcaSends([], [submitted])[0].createdAt, submittedAt);
  const serverRow = {
    id: submitted.id,
    role: "user" as const,
    author: "",
    text: "hello",
    createdAt: "2026-11-29T16:02:05.000Z",
  };
  assert.deepEqual(withOrcaSends([serverRow], [submitted]), [serverRow]);
  const queued = {
    ...original,
    queued: [{ id: "op", text: "hello", paused: false, steering: false }],
  };
  assert.deepEqual(unconfirmedOrcaSends([send], queued), []);
  const messages = [
    {
      id: "dispatched",
      operationId: "op",
      role: "user" as const,
      author: "",
      text: "hello",
    },
  ];
  assert.deepEqual(unconfirmedOrcaSends([send], { ...original, messages }), []);
  assert.deepEqual(withOrcaSends(messages, [send]), messages);
});

test("Orca group replaces its cached copy of a post reply when the journal resolves it", () => {
  const old = {
    id: "post:summary",
    role: "assistant" as const,
    author: "Bot",
    text: "reply",
  };
  const same = { ...old, id: "post:native-item" };
  const other = { ...old, id: "other-post:native-item" };
  assert.deepEqual(mergePartialOrcaGroup([old, other], [same]), [same, other]);
});
