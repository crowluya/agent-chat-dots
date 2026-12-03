const number = (n) => Number.isSafeInteger(n) && n >= 0;
const delta = (s) => typeof s === "string" && s.length > 0;
const duration = (start, end) =>
  start !== null && end > start ? Math.round(end - start) : null;

/** AGY reports reasoning inside output_tokens, often only on DONE. */
export class AntigravityMetrics {
  constructor(emit) {
    this.emit = emit;
    this.steps = new Map();
  }
  accept(frame, now) {
    const step = frame.step_update;
    if (
      frame.event !== "step_update" ||
      step?.step_type !== "agent_response" ||
      !number(step.step_index) ||
      !["ACTIVE", "DONE"].includes(step.state)
    )
      return;
    const index = step.step_index;
    const timing = this.steps.get(index) ?? { first: null, last: null };
    if (timing.done) return;
    if (delta(step.text_delta)) {
      timing.first ??= now;
      timing.last = now;
    }
    const done = step.state === "DONE";
    const { output_tokens: output, thinking_tokens: thinking } =
      step.usage ?? {};
    const visible =
      number(output) && number(thinking) && thinking <= output
        ? output - thinking
        : null;
    const ms = duration(timing.first, timing.last);
    this.steps.set(index, { ...timing, done });
    if (
      timing.first !== null &&
      (done || !timing.published || visible !== null)
    ) {
      this.publish(index, visible, ms > 0 ? ms : null, done);
      this.steps.get(index).published = true;
    }
  }
  publish(index, output, ms, done) {
    this.emit({
      step_id: `response:${index}`,
      attempt_id: "1",
      output_tokens: output,
      decode_ms: ms,
      phase: done ? "complete" : "generating",
    });
  }
  end() {
    for (const [index, step] of this.steps)
      if (!step.done && step.published) this.publish(index, null, null, true);
  }
}

/** Observes client-stream delivery boundaries, never tool/task elapsed time. */
export class ClaudeMetrics {
  constructor(emit) {
    this.emit = emit;
    this.open = null;
  }
  accept(frame, now) {
    if (frame.type !== "stream_event" || frame.parent_tool_use_id) return;
    const e = frame.event;
    if (!e) return;
    if (e.type === "message_start") {
      this.open = {
        id: e.message?.id,
        first: null,
        output: null,
        usage: e.message?.usage,
      };
      this.publish(now, "generating");
    } else if (this.open && e.type === "content_block_delta") {
      const d = e.delta || {};
      if (
        ["text_delta", "thinking_delta", "input_json_delta"].includes(d.type) &&
        delta(d.text ?? d.thinking ?? d.partial_json)
      )
        this.open.first ??= now;
    } else if (this.open && e.type === "content_block_start") {
      // A tool-use block's name is already generated output, as in DSH.
      if (e.content_block?.type === "tool_use" && delta(e.content_block.name))
        this.open.first ??= now;
    } else if (this.open && e.type === "message_delta") {
      if (number(e.usage?.output_tokens)) {
        this.open.output = e.usage.output_tokens;
        this.publish(now, "generating");
      }
    } else if (this.open && e.type === "message_stop") {
      this.publish(now, "complete");
      this.open = null;
    }
  }
  publish(now, phase) {
    const o = this.open;
    if (o && delta(o.id))
      this.emit({
        step_id: o.id,
        attempt_id: o.id,
        output_tokens: o.output,
        ...(number(o.usage?.input_tokens)
          ? {
              context_usage: {
                used_tokens:
                  o.usage.input_tokens +
                  (o.usage.cache_read_input_tokens || 0) +
                  (o.usage.cache_creation_input_tokens || 0) +
                  (o.output || 0),
                input_tokens:
                  o.usage.input_tokens +
                  (o.usage.cache_read_input_tokens || 0) +
                  (o.usage.cache_creation_input_tokens || 0),
                output_tokens: o.output,
                cache_read_tokens: o.usage.cache_read_input_tokens ?? null,
                window_tokens: null,
                observed_at: Date.now(),
              },
            }
          : {}),
        decode_ms: duration(o.first, now),
        phase,
      });
  }
  end() {
    // An interrupted stream has no reliable final token count.
    if (this.open?.id)
      this.emit({
        step_id: this.open.id,
        attempt_id: this.open.id,
        output_tokens: null,
        decode_ms: null,
        phase: "complete",
      });
    this.open = null;
  }
}

export class CodexMetrics {
  constructor(emit) {
    this.emit = emit;
    this.thread = null;
    this.turns = new Map();
  }
  input(frame) {
    if (frame.method === "turn/start" && delta(frame.params?.threadId))
      this.thread ??= frame.params.threadId;
  }
  accept(frame, now) {
    const p = frame.params || {};
    if (!this.thread || p.threadId !== this.thread) return;
    const turnId = p.turnId || p.turn?.id;
    if (!delta(turnId)) return;
    let t = this.turns.get(turnId);
    if (!t) {
      t = { first: null, seen: new Set(), index: 0, toolBoundary: null };
      this.turns.set(turnId, t);
    }
    if (
      [
        "item/agentMessage/delta",
        "item/reasoning/textDelta",
        "item/reasoning/summaryTextDelta",
      ].includes(frame.method) &&
      delta(p.delta)
    ) {
      if (t.first === null) {
        t.toolBoundary = null;
        this.emit({
          step_id: turnId,
          attempt_id: `${turnId}:${t.index + 1}`,
          output_tokens: null,
          decode_ms: null,
          phase: "generating",
        });
      }
      t.first ??= now;
    } else if (
      frame.method === "item/started" &&
      [
        "commandExecution",
        "mcpToolCall",
        "fileChange",
        "dynamicToolCall",
        "webSearch",
        "collabAgentToolCall",
      ].includes(p.item?.type)
    ) {
      t.toolBoundary ??= now;
    } else if (frame.method === "thread/tokenUsage/updated") {
      const u = p.tokenUsage;
      if (!u?.last || !u?.total || !number(u.total.outputTokens)) return;
      const fingerprint = JSON.stringify([
        u.total.inputTokens,
        u.total.outputTokens,
        u.total.cachedInputTokens,
        u.total.cacheWriteInputTokens,
        u.total.reasoningOutputTokens,
      ]);
      if (t.seen.has(fingerprint)) return;
      t.seen.add(fingerprint);
      if (!number(u.last.outputTokens)) return;
      this.emit({
        step_id: turnId,
        attempt_id: `${turnId}:${++t.index}`,
        output_tokens: u.last.outputTokens,
        ...(number(u.last.totalTokens)
          ? {
              context_usage: {
                used_tokens: u.last.totalTokens,
                window_tokens: number(u.modelContextWindow)
                  ? u.modelContextWindow
                  : null,
                input_tokens: number(u.last.inputTokens)
                  ? u.last.inputTokens
                  : null,
                output_tokens: u.last.outputTokens,
                cache_read_tokens: number(u.last.cachedInputTokens)
                  ? u.last.cachedInputTokens
                  : null,
                observed_at: Date.now(),
              },
            }
          : {}),
        decode_ms: duration(t.first, t.toolBoundary ?? now),
        phase: "complete",
      });
      t.first = null;
      t.toolBoundary = null;
    } else if (frame.method === "turn/completed") {
      if (t.first !== null)
        this.emit({
          step_id: turnId,
          attempt_id: `${turnId}:${t.index + 1}`,
          output_tokens: null,
          decode_ms: null,
          phase: "complete",
        });
      this.turns.delete(turnId);
    }
  }
  end() {
    for (const [id, t] of this.turns)
      if (t.first !== null)
        this.emit({
          step_id: id,
          attempt_id: `${id}:${t.index + 1}`,
          output_tokens: null,
          decode_ms: null,
          phase: "complete",
        });
    this.turns.clear();
  }
}

/** DSH's own helper determines first-token time from compact durable records. */
export function dshSample(event, firstTokenTime) {
  if (event.type !== "assistant/message") return null;
  const output = event.data?.usage?.outputTokens;
  return {
    step_id: `${event.data.turn}:${event.data.step}`,
    attempt_id: `${event.data.turn}:${event.data.step}`,
    output_tokens: number(output) ? output : null,
    decode_ms:
      Number.isFinite(firstTokenTime) && event.time > firstTokenTime
        ? Math.round(event.time - firstTokenTime)
        : null,
  };
}
