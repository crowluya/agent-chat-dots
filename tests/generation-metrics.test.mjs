import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  rm,
  readdir,
  readFile,
  writeFile,
  chmod,
  symlink,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  MetricWriter,
  GenerationMetrics,
  metricContext,
} from "../server/generation-metrics.mjs";
import { AntigravityMetrics } from "../server/generation-adapters.mjs";
const U = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  W = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  T = "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  A = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const context = { user: U, workspace: W, task: T, agent: A };
const sample = {
  step_id: "step",
  attempt_id: "attempt",
  output_tokens: 850,
  decode_ms: 10000,
};

test("AGY observes real answer deltas, excludes reasoning and does not count the result twice", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "agy-metrics-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const writer = new MetricWriter({ root, context, provider: "antigravity" });
  const adapter = new AntigravityMetrics((metric) => writer.record(metric));
  const update = (
    now,
    state,
    step_index,
    text_delta,
    usage,
    step_type = "agent_response",
  ) =>
    adapter.accept(
      {
        event: "step_update",
        step_update: { step_type, step_index, state, text_delta, usage },
      },
      now,
    );
  const replyUsage = { output_tokens: 7136, thinking_tokens: 6915 };
  update(1, "DONE", 0, "hidden thinking", replyUsage, "thinking");
  update(85081, "ACTIVE", 1, "1. ");
  await writer.close();
  const read = () =>
    new GenerationMetrics({ root, owner: U, workspaces: [W] }).rows(U, W, T);
  const pending = await read();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].input.measurement, "unavailable");
  assert.equal(pending[0].input.phase, "generating");
  update(87364, "ACTIVE", 1, "Rest of the checklist.");
  update(87645, "DONE", 1, "\n", replyUsage);
  update(88645, "DONE", 1, "\n", replyUsage);
  adapter.accept({ event: "result", result: { usage: replyUsage } }, 91000);
  update(99000, "DONE", 2, "Only one frame.", replyUsage);
  update(100000, "ACTIVE", 3, "Interrupted");
  update(101000, "ACTIVE", 3, " text", {
    output_tokens: 10,
    thinking_tokens: 0,
  });
  adapter.end();
  await writer.close();
  const rows = await read();
  const [reply, single, interrupted] = rows
    .map((r) => r.input)
    .sort((a, b) => a.step_id.localeCompare(b.step_id));
  assert.equal(rows.length, 3);
  assert.equal(reply.output_tokens, 221);
  assert.equal(reply.decode_ms, 2564);
  assert.equal(reply.phase, "complete");
  assert.equal(single.decode_ms, null);
  assert.equal(interrupted.output_tokens, null);
  assert.equal(interrupted.decode_ms, null);
});

test("private snapshots survive reload, replace attempts, separate processes and users, and retain no unapproved payload", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "generation-metrics-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const a = new MetricWriter({ root, context, provider: "codex" });
  const b = new MetricWriter({ root, context, provider: "claude" });
  await Promise.all([
    a.record({ ...sample, content: "PRIVATE-TEXT", token: "SECRET" }),
    b.record(sample),
  ]);
  const read = () => new GenerationMetrics({ root, owner: U, workspaces: [W] });
  const first = await read().rows(U, W, T);
  assert.equal(first.length, 2);
  assert(first.every((r) => r.seq < 0 && Number.isSafeInteger(r.seq)));
  assert.equal(new Set(first.map((r) => r.seq)).size, 2);
  await a.record({ ...sample, output_tokens: 1700, decode_ms: 20000 });
  const second = await read().rows(U, W, T);
  assert.deepEqual(
    first.map((r) => r.seq),
    second.map((r) => r.seq),
  );
  assert.equal(
    second.reduce((n, r) => n + r.input.output_tokens, 0),
    2550,
  );
  assert.deepEqual(await read().rows(A, W, T), []);
  assert.deepEqual(await read().rows(U, A, T), []);
  assert.deepEqual(await read().rows(U, W, "../escape"), []);
  assert.equal(
    metricContext({
      APP_METRICS_USER_ID: U,
      MULTICA_WORKSPACE_ID: W,
      MULTICA_TASK_ID: T,
      MULTICA_AGENT_ID: A,
    }).task,
    T,
  );
  const dir = path.join(root, U, W, T);
  for (const file of await readdir(dir)) {
    const raw = await readFile(path.join(dir, file), "utf8");
    assert(!raw.includes("PRIVATE-TEXT") && !raw.includes("SECRET"));
  }
  const one = path.join(dir, (await readdir(dir))[0]);
  await writeFile(one, '{"version":999}');
  assert.equal((await read().rows(U, W, T))[0].input.output_tokens, null);
});

test("metrics reject symlinks, shared permissions and invalid numeric data", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "generation-metrics-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const writer = new MetricWriter({ root, context, provider: "dsh" });
  assert.throws(() => writer.record({ ...sample, output_tokens: Infinity }));
  await writer.record(sample);
  const service = new GenerationMetrics({ root, owner: U, workspaces: [W] });
  const dir = path.join(root, U, W, T),
    file = path.join(dir, (await readdir(dir))[0]);
  await chmod(file, 0o644);
  assert.equal((await service.rows(U, W, T))[0].input.decode_ms, null);
  await rm(file);
  await symlink(path.join(root, "external.json"), file);
  assert.equal((await service.rows(U, W, T))[0].input.decode_ms, null);
});

test("streaming usage replaces one numeric-only identity and terminal cancellation clears partial data", async (t) => {
  const root = await mkdtemp(
    path.join(os.tmpdir(), "live-generation-metrics-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const writer = new MetricWriter({ root, context, provider: "claude" });
  const read = () =>
    new GenerationMetrics({ root, owner: U, workspaces: [W] }).rows(U, W, T);
  await writer.record({
    ...sample,
    phase: "generating",
    output_tokens: 100,
    decode_ms: 1000,
    text: "DO-NOT-STORE",
  });
  const first = await read();
  assert.equal(first[0].input.phase, "generating");
  await writer.record({
    ...sample,
    phase: "generating",
    output_tokens: 240,
    decode_ms: 2000,
  });
  const next = await read();
  assert.equal(next.length, 1);
  assert.equal(next[0].seq, first[0].seq);
  assert.equal(next[0].input.output_tokens, 240);
  assert(!JSON.stringify(next).includes("DO-NOT-STORE"));
  await writer.record({
    ...sample,
    phase: "complete",
    output_tokens: null,
    decode_ms: null,
  });
  const cancelled = (await read())[0].input;
  assert.equal(cancelled.phase, "complete");
  assert.equal(cancelled.measurement, "unavailable");
  assert.throws(() => writer.record({ ...sample, phase: "untrusted" }));
});

test("context measurements survive private writer-reader round trip without prompt fields", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "context-roundtrip-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const writer = new MetricWriter({ root, context, provider: "codex" });
  await writer.record({
    ...sample,
    context_usage: {
      used_tokens: 123800,
      window_tokens: 300000,
      input_tokens: 122800,
      output_tokens: 1000,
      cache_read_tokens: 30000,
      observed_at: 123,
      private_prompt: "NEVER-STORE",
    },
  });
  const reader = new GenerationMetrics({ root, owner: U, workspaces: [W] });
  const rows = await reader.rows(U, W, T);
  assert.equal(rows[0].input.context_usage.used_tokens, 123800);
  assert(!JSON.stringify(rows).includes("NEVER-STORE"));
  assert.deepEqual(await reader.rows(A, W, T), []);
  const dir = path.join(root, U, W, T);
  assert(
    !(await readFile(path.join(dir, (await readdir(dir))[0]), "utf8")).includes(
      "NEVER-STORE",
    ),
  );
});
