import { readFile } from "node:fs/promises";
import {
  MetricWriter,
  metricContext,
} from "../../server/generation-metrics.mjs";
import { dshSample } from "../../server/generation-adapters.mjs";

export const name = "agent-chat-generation-metrics";
export const inject = ["sessions"];
export async function apply(ctx) {
  const context = metricContext(process.env);
  if (!context || !process.env.APP_METRICS_CONFIG) return;
  let config, writer, firstToken;
  try {
    config = JSON.parse(await readFile(process.env.APP_METRICS_CONFIG, "utf8"));
    if (
      config.owner !== context.user ||
      !config.workspaces.includes(context.workspace)
    )
      return;
    firstToken = (await import(config.dshLlmModule))
      .assistantStreamFirstTokenTime;
    if (typeof firstToken !== "function") return;
    writer = new MetricWriter({ root: config.root, context, provider: "dsh" });
  } catch {
    return;
  }
  const opened = new Set();
  const first = new Map();
  const attempts = new Map();
  let mainSession = null;
  ctx.on("session/event", (session, event) => {
    // Only steps started in THIS process belong to this task. Resumed session
    // history and session-wide statistics are never charged to this card.
    const id = `${session.id}:${event.data?.turn}:${event.data?.step}`;
    if (event.type === "step/start") mainSession ??= session.id;
    if (session.id !== mainSession) return;
    if (event.type === "step/start") {
      opened.add(id);
      void writer
        .record({
          step_id: id,
          attempt_id: id,
          output_tokens: null,
          decode_ms: null,
          phase: "generating",
        })
        .catch(() => {});
    }
    if (event.type === "step/end" && opened.has(id)) {
      opened.delete(id);
      first.delete(id);
      void writer
        .record({
          step_id: id,
          attempt_id: id,
          output_tokens: null,
          decode_ms: null,
          phase: "complete",
        })
        .catch(() => {});
    }
    if (event.type === "assistant/attempt" && opened.has(id)) {
      const time = firstToken(event.data.stream || []);
      if (time !== undefined && !first.has(id)) first.set(id, time);
    }
    if (event.type === "assistant/message" && opened.has(id)) {
      const sample = dshSample(
        event,
        first.get(id) ?? firstToken(event.data.stream || []),
      );
      opened.delete(id);
      first.delete(id);
      if (sample)
        void writer
          .record({ ...sample, step_id: id, attempt_id: id, phase: "complete" })
          .catch(() => {});
    }
  });
  // DSH publishes process-local chunks before durable assistant/message.
  // Observe numeric usage only; no chunk text is retained or estimated.
  ctx.on("agent/assistant-stream", ({ agent, frame }) => {
    if (agent?.session?.id !== mainSession || !frame) return;
    if (frame.type === "start") {
      const id = `${mainSession}:${frame.turn}:${frame.step}`;
      if (opened.has(id)) attempts.set(frame.attemptId, { id, first: null });
    } else if (frame.type === "chunk") {
      const attempt = attempts.get(frame.attemptId);
      if (!attempt || !opened.has(attempt.id)) return;
      const tokenTime = firstToken([
        { type: "chunk", time: frame.time, chunk: frame.chunk },
      ]);
      if (Number.isFinite(tokenTime)) {
        attempt.first ??= tokenTime;
        if (!first.has(attempt.id)) first.set(attempt.id, tokenTime);
      }
      if (frame.chunk?.type === "usage") {
        const output = frame.chunk.usage?.outputTokens;
        if (!Number.isSafeInteger(output) || output < 0) return;
        void writer
          .record({
            step_id: attempt.id,
            attempt_id: attempt.id,
            output_tokens: output,
            decode_ms:
              attempt.first !== null && frame.time > attempt.first
                ? Math.round(frame.time - attempt.first)
                : null,
            phase: "generating",
          })
          .catch(() => {});
      }
    } else if (frame.type === "end") {
      attempts.delete(frame.attemptId);
    }
  });
  // Cordis awaits async disposers on normal profile shutdown.
  ctx.on("dispose", async () => {
    for (const id of opened)
      await writer
        .record({
          step_id: id,
          attempt_id: id,
          output_tokens: null,
          decode_ms: null,
          phase: "complete",
        })
        .catch(() => {});
    await writer.close().catch(() => {});
  });
}
