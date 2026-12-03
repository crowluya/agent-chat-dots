import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { apply } from "../scripts/telemetry/dsh-plugin.mjs";
import { GenerationMetrics } from "../server/generation-metrics.mjs";

test("DSH plugin skips resumed history and unrelated sessions, keeps retry first-token timing, and flushes on disposal", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "dsh-metrics-plugin-"));
  const U = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    W = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    T = "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    A = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const helper = path.join(root, "helper.mjs"),
    config = path.join(root, "config.json");
  await writeFile(
    helper,
    "export const assistantStreamFirstTokenTime = stream => stream[0]?.time;",
  );
  await writeFile(
    config,
    JSON.stringify({
      root,
      owner: U,
      workspaces: [W],
      dshLlmModule: pathToFileURL(helper).href,
    }),
  );
  const injected = {
    APP_METRICS_CONFIG: config,
    APP_METRICS_USER_ID: U,
    MULTICA_WORKSPACE_ID: W,
    MULTICA_TASK_ID: T,
    MULTICA_AGENT_ID: A,
  };
  const previous = Object.fromEntries(
    Object.keys(injected).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, injected);
  t.after(async () => {
    for (const [k, v] of Object.entries(previous))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    await rm(root, { recursive: true, force: true });
  });
  const hooks = new Map();
  await apply({ on: (name, fn) => hooks.set(name, fn) });
  const send = (session, type, time, data) =>
    hooks.get("session/event")({ id: session }, { type, time, data });
  const data = {
    turn: 1,
    step: 1,
    usage: { outputTokens: 183 },
    stream: [{ time: 2500 }],
  };
  send("session", "assistant/message", 3200, data); // replayed history
  send("session", "step/start", 1000, { turn: 1, step: 1 });
  send("other-session", "step/start", 1001, { turn: 1, step: 1 });
  send("other-session", "assistant/message", 3200, data);
  send("session", "assistant/attempt", 2000, {
    turn: 1,
    step: 1,
    stream: [{ time: 1200 }],
  });
  send("session", "assistant/message", 3200, data);
  send("session", "assistant/message", 3300, data); // defensive duplicate
  await hooks.get("dispose")();
  const rows = await new GenerationMetrics({
    root,
    owner: U,
    workspaces: [W],
  }).rows(U, W, T);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].input.output_tokens, 183);
  assert.equal(rows[0].input.decode_ms, 2000);
});

test("DSH transient usage reaches the numeric snapshot before settlement and partial usage is discarded on step failure", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "dsh-live-metrics-"));
  const U = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    W = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    T = "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    A = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const helper = path.join(root, "helper.mjs"),
    config = path.join(root, "config.json");
  await writeFile(
    helper,
    'export const assistantStreamFirstTokenTime = stream => stream.find(r => r.chunk?.type === "text-delta" && r.chunk.text)?.time;',
  );
  await writeFile(
    config,
    JSON.stringify({
      root,
      owner: U,
      workspaces: [W],
      dshLlmModule: pathToFileURL(helper).href,
    }),
  );
  const injected = {
    APP_METRICS_CONFIG: config,
    APP_METRICS_USER_ID: U,
    MULTICA_WORKSPACE_ID: W,
    MULTICA_TASK_ID: T,
    MULTICA_AGENT_ID: A,
  };
  const previous = Object.fromEntries(
    Object.keys(injected).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, injected);
  t.after(async () => {
    for (const [k, v] of Object.entries(previous))
      v === undefined ? delete process.env[k] : (process.env[k] = v);
    await rm(root, { recursive: true, force: true });
  });
  const hooks = new Map();
  await apply({ on: (name, fn) => hooks.set(name, fn) });
  const event = (type, time, data) =>
    hooks.get("session/event")({ id: "main" }, { type, time, data });
  const stream = (frame) =>
    hooks.get("agent/assistant-stream")({
      agent: { session: { id: "main" } },
      frame: { attemptId: "attempt", ...frame },
    });
  const reader = new GenerationMetrics({ root, owner: U, workspaces: [W] });
  const until = async (expected) => {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const rows = await reader.rows(U, W, T);
      if (rows[0]?.input.output_tokens === expected) return rows;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail(`did not observe provider usage ${expected}`);
  };
  event("step/start", 0, { turn: 1, step: 1 });
  stream({ type: "start", turn: 1, step: 1 });
  stream({
    type: "chunk",
    time: 1000,
    chunk: {
      type: "text-delta",
      index: 0,
      text: "never estimate tokens from this",
    },
  });
  stream({
    type: "chunk",
    time: 2000,
    chunk: { type: "usage", usage: { outputTokens: 100 } },
  });
  const first = await until(100);
  assert.equal(first[0].input.phase, "generating");
  assert.equal(first[0].input.decode_ms, 1000);
  stream({
    type: "chunk",
    time: 3000,
    chunk: { type: "usage", usage: { outputTokens: 240 } },
  });
  assert.equal((await until(240))[0].seq, first[0].seq);
  // A different session's event cannot overwrite this task's live sample.
  hooks.get("agent/assistant-stream")({
    agent: { session: { id: "other" } },
    frame: {
      type: "chunk",
      attemptId: "attempt",
      time: 4000,
      chunk: { type: "usage", usage: { outputTokens: 9999 } },
    },
  });
  event("step/end", 4000, { turn: 1, step: 1 });
  const ended = await until(null);
  assert.equal(ended[0].input.phase, "complete");
  assert.equal(ended[0].input.decode_ms, null);
  stream({ type: "end" });
  await hooks.get("dispose")();
});
