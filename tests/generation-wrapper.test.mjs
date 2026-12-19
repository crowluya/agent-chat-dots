import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { GenerationMetrics } from "../server/generation-metrics.mjs";
const U = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  W = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  T = "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  A = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const invoke = (config, args, env, signal = false) =>
  new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["scripts/telemetry/client-wrapper.mjs", config, ...args],
      { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] },
    );
    let stdout = "",
      stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Wrapper did not terminate"));
    }, 5000);
    // Wait for the wrapper to observe the first delta before releasing the
    // final frames. A busy VM may deliver timed writes in a single pipe read.
    const stream = args.includes("stream-json");
    const sendInput = () => child.stdin.end("exact-input-中文\n");
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (b) => {
      stdout += b;
      if (stream && !child.stdin.writableEnded && stdout.includes("content_block_delta"))
        sendInput();
      if (signal && stdout.includes("READY")) child.kill("SIGTERM");
    });
    child.stderr.on("data", (b) => {
      stderr += b;
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      clearTimeout(timeout);
      resolve({ code, signal, stdout, stderr });
    });
    if (!signal && !stream) sendInput();
  });

test("wrapper preserves stdout bytes, stdin bytes, final usage, nonzero exit and cancellation; failed telemetry does not fail the task", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "metrics-wrapper-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = path.join(root, "provider.mjs"),
    config = path.join(root, "config.json");
  const frames = [
    {
      type: "stream_event",
      event: { type: "message_start", message: { id: "m1" } },
    },
    {
      type: "stream_event",
      event: {
        type: "content_block_delta",
        delta: { type: "text_delta", text: "中文" },
      },
    },
    {
      type: "stream_event",
      event: { type: "message_delta", usage: { output_tokens: 10 } },
    },
    { type: "stream_event", event: { type: "message_stop" } },
  ];
  const expected = frames.map((f) => JSON.stringify(f) + "\n").join("");
  await writeFile(
    target,
    `#!${process.execPath}
if (process.argv.includes("--wait")) {
  console.log("READY");
  setInterval(() => {}, 1000);
} else {
  const frames = ${JSON.stringify(frames)};
  for (const f of frames.slice(0, 2)) console.log(JSON.stringify(f));
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const b of process.stdin) input += b;
  if (input !== "exact-input-中文\\n") process.exit(9);
  await new Promise(resolve => setTimeout(resolve, 3));
  for (const f of frames.slice(2)) console.log(JSON.stringify(f));
  process.exitCode = 7;
}
`,
    { mode: 0o700 },
  );
  const settings = {
    root: path.join(root, "data"),
    owner: U,
    workspaces: [W],
    provider: "claude",
    executable: target,
  };
  await writeFile(config, JSON.stringify(settings));
  const env = {
    MULTICA_WORKSPACE_ID: W,
    MULTICA_TASK_ID: T,
    MULTICA_AGENT_ID: A,
  };
  const first = await invoke(config, ["stream-json"], env);
  assert.equal(first.code, 7);
  assert.equal(first.stdout, expected);
  assert.equal(first.stderr, "");
  const rows = await new GenerationMetrics({
    root: settings.root,
    owner: U,
    workspaces: [W],
  }).rows(U, W, T);
  assert.equal(rows[0].input.output_tokens, 10);
  assert(rows[0].input.decode_ms > 0);
  const blocked = path.join(root, "blocked");
  await writeFile(blocked, "not-a-directory");
  await writeFile(config, JSON.stringify({ ...settings, root: blocked }));
  const second = await invoke(config, ["stream-json"], env);
  assert.equal(second.code, 7);
  assert.equal(second.stdout, expected);
  const cancelled = await invoke(config, ["--wait"], env, true);
  assert.equal(cancelled.signal, "SIGTERM");
  await writeFile(
    target,
    `#!${process.execPath}\nconsole.log(process.env.MULTICA_DSH_SESSION_ROOT);\n`,
    { mode: 0o700 },
  );
  const oldRuntime = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  await writeFile(
    config,
    JSON.stringify({
      ...settings,
      provider: "dsh",
      dshPatch: "unused-by-fixture.yml",
      sessionRuntime: oldRuntime,
    }),
  );
  const newRoot = path.join(root, "dsh-sessions", "new-runtime", A);
  const preserved = await invoke(config, ["--stdio"], {
    ...env,
    MULTICA_DSH_SESSION_ROOT: newRoot,
  });
  assert.equal(preserved.code, 0);
  assert.equal(
    preserved.stdout.trim(),
    path.join(root, "dsh-sessions", oldRuntime, A),
  );
  const unrelated = path.join(root, "unrelated", A);
  assert.equal(
    (
      await invoke(config, ["--stdio"], {
        ...env,
        MULTICA_DSH_SESSION_ROOT: unrelated,
      })
    ).stdout.trim(),
    unrelated,
  );
});
