#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { performance } from "node:perf_hooks";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import {
  MetricWriter,
  metricContext,
} from "../../server/generation-metrics.mjs";
import {
  AntigravityMetrics,
  ClaudeMetrics,
  CodexMetrics,
} from "../../server/generation-adapters.mjs";

// Decode a bounded observation copy; the transport itself is forwarded as bytes.
export function jsonLines(accept, limit = 4 * 1024 * 1024) {
  const decoder = new StringDecoder("utf8");
  let line = "",
    skipping = false;
  return (chunk) => {
    for (const part of decoder.write(chunk).split(/(?<=\n)/)) {
      const end = part.endsWith("\n");
      if (!skipping) {
        line += part;
        if (line.length > limit) {
          skipping = true;
          line = "";
        }
      }
      if (end) {
        if (!skipping) {
          try {
            accept(JSON.parse(line));
          } catch {
            /* Observation is fail-soft. */
          }
        }
        line = "";
        skipping = false;
      }
    }
  };
}

export async function runWrapper(config, args, { env = process.env } = {}) {
  const childEnv = { ...env, APP_METRICS_USER_ID: config.owner };
  const context = metricContext(childEnv);
  // Probe and non-task invocations must behave like the provider's own CLI.
  const observe = context && config.workspaces.includes(context.workspace);
  let writer, adapter;
  if (observe) {
    writer = new MetricWriter({
      root: config.root,
      context,
      provider: config.provider,
    });
    const emit = (sample) => {
      void writer.record(sample).catch(() => {});
    };
    if (config.provider === "codex") adapter = new CodexMetrics(emit);
    if (config.provider === "claude") adapter = new ClaudeMetrics(emit);
    if (config.provider === "antigravity" && args.includes("stream-json"))
      adapter = new AntigravityMetrics(emit);
    if (
      config.provider === "claude" &&
      args.includes("stream-json") &&
      !args.includes("--include-partial-messages")
    )
      args = [...args, "--include-partial-messages"];
    if (config.provider === "dsh" && args.includes("--stdio")) {
      const pos = args.indexOf("--stdio");
      args = [
        ...args.slice(0, pos),
        "--patch",
        config.dshPatch,
        ...args.slice(pos),
      ];
      childEnv.APP_METRICS_CONFIG = config.configFile;
      // A metrics profile has a new Multica runtime ID. Keep each existing
      // agent's native DSH session root so rebinding does not lose its context.
      const sessionRoot = childEnv.MULTICA_DSH_SESSION_ROOT;
      if (
        config.sessionRuntime &&
        sessionRoot &&
        path.basename(sessionRoot) === context.agent &&
        path.basename(path.dirname(path.dirname(sessionRoot))) ===
          "dsh-sessions"
      )
        childEnv.MULTICA_DSH_SESSION_ROOT = path.join(
          path.dirname(path.dirname(sessionRoot)),
          config.sessionRuntime,
          context.agent,
        );
    }
  }
  const target = await realpath(config.executable);
  if (target === (await realpath(process.argv[1])))
    throw new Error("Recursive metrics wrapper");
  const child = spawn(target, args, {
    env: childEnv,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const input = jsonLines((frame) => adapter?.input?.(frame));
  const output = jsonLines((frame) =>
    adapter?.accept(frame, performance.now()),
  );
  if (adapter) {
    process.stdin.on("data", input);
    child.stdout.on("data", output);
  }
  process.stdin.pipe(child.stdin);
  child.stdout.pipe(process.stdout);
  child.stdin.on("error", () => {}); // EPIPE is settled by the child's exit status.
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  const forward = Object.fromEntries(
    signals.map((s) => [s, () => child.kill(s)]),
  );
  for (const s of signals) process.on(s, forward[s]);
  const result = await new Promise((resolve) => {
    child.once("error", () => resolve({ code: 127, signal: null }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  // Drain stdout before finalizing the adapter; exit may precede pipe close.
  if (!child.stdout.destroyed)
    await new Promise((resolve) => child.stdout.once("close", resolve));
  process.stdin.unpipe(child.stdin);
  process.stdin.off("data", input);
  process.stdin.pause();
  adapter?.end();
  await writer?.close().catch(() => {});
  for (const s of signals) process.off(s, forward[s]);
  return result;
}

export async function main(configFile, args = process.argv.slice(2)) {
  const config = JSON.parse(await readFile(configFile, "utf8"));
  const result = await runWrapper({ ...config, configFile }, args);
  if (result.signal) {
    process.kill(process.pid, result.signal);
    return;
  }
  process.exitCode = result.code ?? 1;
}
if (
  process.argv[1] &&
  pathToFileURL(fileURLToPath(import.meta.url)).href ===
    pathToFileURL(process.argv[1]).href
) {
  const [config, ...args] = process.argv.slice(2);
  await main(config, args);
}
