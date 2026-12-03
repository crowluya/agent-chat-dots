import test from "node:test";
import assert from "node:assert/strict";
import {
  ClaudeMetrics,
  CodexMetrics,
  dshSample,
} from "../server/generation-adapters.mjs";
import { jsonLines } from "../scripts/telemetry/client-wrapper.mjs";

test("Claude uses real message-level final usage, includes reasoning, excludes inter-message tools, and ignores subagent streams", () => {
  const samples = [],
    a = new ClaudeMetrics((s) => samples.push(s));
  const event = (e, now, parent) =>
    a.accept(
      { type: "stream_event", event: e, parent_tool_use_id: parent },
      now,
    );
  event(
    {
      type: "message_start",
      message: { id: "m1", usage: { output_tokens: 1 } },
    },
    0,
  );
  event(
    {
      type: "content_block_delta",
      delta: { type: "thinking_delta", thinking: "r" },
    },
    800,
  );
  event(
    { type: "content_block_delta", delta: { type: "text_delta", text: "x" } },
    1500,
  );
  event({ type: "message_delta", usage: { output_tokens: 850 } }, 10790);
  event({ type: "message_stop" }, 10800);
  event({ type: "message_start", message: { id: "child" } }, 12000, "parent");
  event({ type: "message_stop" }, 13000, "parent");
  event({ type: "message_start", message: { id: "m2" } }, 90000);
  event(
    {
      type: "content_block_start",
      content_block: { type: "tool_use", name: "Bash" },
    },
    91000,
  );
  event({ type: "message_delta", usage: { output_tokens: 170 } }, 92900);
  event({ type: "message_stop" }, 93000);
  a.end();
  assert.deepEqual(
    samples
      .filter((s) => s.phase === "complete")
      .map((s) => [s.output_tokens, s.decode_ms]),
    [
      [850, 10000],
      [170, 2000],
    ],
  );
  event({ type: "message_start", message: { id: "incomplete" } }, 100000);
  a.end();
  assert.equal(samples.at(-1).output_tokens, null);
});

test("Codex binds the root thread, deduplicates usage, excludes tool intervals, and never substitutes total usage", () => {
  const samples = [],
    a = new CodexMetrics((s) => samples.push(s));
  a.input({ method: "turn/start", params: { threadId: "root" } });
  const emit = (method, params, now, threadId = "root") =>
    a.accept({ method, params: { threadId, turnId: "t1", ...params } }, now);
  const usage = (total, last) => ({
    tokenUsage: {
      total: { outputTokens: total, inputTokens: 20 },
      last: { outputTokens: last },
    },
  });
  emit("item/agentMessage/delta", { delta: "child" }, 1, "child");
  emit("thread/tokenUsage/updated", usage(999999, 999999), 10, "child");
  emit("item/reasoning/summaryTextDelta", { delta: "r" }, 1000);
  emit("item/agentMessage/delta", { delta: "x" }, 5000);
  emit("thread/tokenUsage/updated", usage(850, 850), 11000);
  emit("thread/tokenUsage/updated", usage(850, 850), 12000);
  emit("item/started", { item: { type: "commandExecution" } }, 12000);
  emit("item/agentMessage/delta", { delta: "after tool" }, 90000);
  emit("thread/tokenUsage/updated", usage(1020, 170), 92000);
  emit("turn/completed", { turn: { id: "t1", status: "completed" } }, 94000);
  assert.deepEqual(
    samples
      .filter((s) => s.phase === "complete")
      .map((s) => [s.output_tokens, s.decode_ms]),
    [
      [850, 10000],
      [170, 2000],
    ],
  );
  // A count without an observed first fragment is explicitly unknown.
  emit("thread/tokenUsage/updated", usage(1100, 80), 96000);
  assert.equal(samples.at(-1).decode_ms, null);
});

test("DSH requires exact step timing and provider output usage", () => {
  const e = {
    type: "assistant/message",
    time: 12000,
    data: { turn: 2, step: 3, usage: { outputTokens: 850 } },
  };
  assert.deepEqual(dshSample(e, 2000), {
    step_id: "2:3",
    attempt_id: "2:3",
    output_tokens: 850,
    decode_ms: 10000,
  });
  assert.equal(dshSample(e, undefined).decode_ms, null);
  assert.equal(
    dshSample({ ...e, data: { turn: 2, step: 3 } }, 2000).output_tokens,
    null,
  );
});

test("observation parser handles UTF-8 chunk boundaries and discards oversized lines without affecting following frames", () => {
  const frames = [],
    observe = jsonLines((f) => frames.push(f), 40);
  const bytes = Buffer.from('{"text":"中文"}\n');
  for (const b of bytes) observe(Buffer.from([b]));
  observe(Buffer.from("x".repeat(100)));
  observe(Buffer.from('\n{"ok":true}\n'));
  assert.deepEqual(frames, [{ text: "中文" }, { ok: true }]);
});

test("Claude publishes real cumulative usage before message_stop and replaces the same attempt", () => {
  const samples = [],
    a = new ClaudeMetrics((s) => samples.push(s));
  const send = (event, now) => a.accept({ type: "stream_event", event }, now);
  send({ type: "message_start", message: { id: "live" } }, 0);
  assert.equal(samples.at(-1).phase, "generating");
  assert.equal(samples.at(-1).output_tokens, null);
  send(
    {
      type: "content_block_delta",
      delta: { type: "text_delta", text: "content is never token-counted" },
    },
    1000,
  );
  send({ type: "message_delta", usage: { output_tokens: 100 } }, 2000);
  assert.deepEqual(
    [
      samples.at(-1).output_tokens,
      samples.at(-1).decode_ms,
      samples.at(-1).phase,
    ],
    [100, 1000, "generating"],
  );
  send({ type: "message_delta", usage: { output_tokens: 240 } }, 3000);
  assert.equal(samples.at(-1).output_tokens, 240);
  assert.equal(new Set(samples.map((s) => s.attempt_id)).size, 1);
  a.end();
  assert.equal(samples.at(-1).phase, "complete");
  assert.equal(
    samples.at(-1).output_tokens,
    null,
    "interruption invalidates the partial sample",
  );
});

test("Codex marks pending usage immediately and replaces it on completion or cancellation", () => {
  const samples = [],
    a = new CodexMetrics((s) => samples.push(s));
  a.input({ method: "turn/start", params: { threadId: "root" } });
  const send = (method, data, now) =>
    a.accept(
      { method, params: { threadId: "root", turnId: "t", ...data } },
      now,
    );
  send(
    "item/agentMessage/delta",
    { delta: "a long unfinished generation" },
    1000,
  );
  assert.equal(samples.at(-1).phase, "generating");
  assert.equal(samples.at(-1).output_tokens, null);
  send(
    "thread/tokenUsage/updated",
    { tokenUsage: { total: { outputTokens: 50 }, last: { outputTokens: 50 } } },
    2000,
  );
  assert.equal(samples.at(-1).phase, "complete");
  assert.equal(samples[0].attempt_id, samples[1].attempt_id);
  send("item/reasoning/textDelta", { delta: "next" }, 3000);
  const pending = samples.at(-1);
  a.end();
  assert.equal(samples.at(-1).attempt_id, pending.attempt_id);
  assert.equal(samples.at(-1).phase, "complete");
  assert.equal(samples.at(-1).output_tokens, null);
});
