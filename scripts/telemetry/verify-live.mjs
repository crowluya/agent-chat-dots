// Opt-in real provider call. No tools, business messages or native task writes.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { GenerationMetrics } from "../../server/generation-metrics.mjs";
import { jsonLines } from "./client-wrapper.mjs";

const args = process.argv.slice(2);
const value = (n) => args[args.indexOf(n) + 1];
const provider = value("--provider");
if (!["codex", "claude", "dsh"].includes(provider))
  throw new Error("--provider codex|claude|dsh required");
const root = path.resolve(value("--root"));
const config = JSON.parse(
  await readFile(path.join(root, `${provider}.json`), "utf8"),
);
const task = randomUUID(),
  agent = randomUUID(),
  request = randomUUID();
const model = args.includes("--model") ? value("--model") : null;
const withTool = args.includes("--with-tool");
if (withTool && provider !== "codex")
  throw new Error("Tool verification is currently Codex-only");
const prompt = withTool
  ? "Telemetry transport verification. Say one short sentence, then use the shell tool exactly once to run printf 'telemetry-check', then write about 100 words about forests. Do not read or write any files or use any other tools."
  : "Telemetry transport verification only. Do not use any tools, files, network, agents or commands. Write a short original paragraph of about 120 words describing a peaceful forest. Then stop.";
const cliArgs =
  provider === "codex"
    ? ["app-server"]
    : provider === "dsh"
      ? ["--profile", "multica", "--stdio"]
      : [
          "-p",
          "--output-format",
          "stream-json",
          "--verbose",
          "--max-turns",
          "1",
          "--tools",
          "",
          ...(model ? ["--model", model] : []),
          prompt,
        ];
const child = spawn(path.join(root, "bin", `agent-chat-${provider}`), cliArgs, {
  env: {
    ...process.env,
    MULTICA_TASK_ID: task,
    MULTICA_AGENT_ID: agent,
    MULTICA_WORKSPACE_ID: config.workspaces[0],
  },
  stdio: ["pipe", "pipe", "pipe"],
});
const started = Date.now(),
  counts = {},
  usage = [];
let outcome = "incomplete",
  finished = false,
  stderrBytes = 0;
const send = (v) => child.stdin.write(JSON.stringify(v) + "\n");
const stop = () => {
  if (finished) return;
  finished = true;
  child.kill("SIGTERM");
};
const timeout = setTimeout(() => {
  outcome = "timeout";
  stop();
}, 90000);
child.stderr.on("data", (b) => {
  stderrBytes += b.length;
});
child.stdin.on("error", () => {});
child.stdout.on(
  "data",
  jsonLines((frame) => {
    const method = frame.method || frame.type || `response:${frame.id}`;
    counts[method] = (counts[method] || 0) + 1;
    if (provider === "codex") {
      if (frame.id === 1) {
        send({ method: "initialized" });
        send({
          id: 2,
          method: "thread/start",
          params: {
            ...(model ? { model } : {}),
            cwd: process.cwd(),
            approvalPolicy: "never",
            sandbox: "read-only",
          },
        });
      }
      if (frame.id === 2 && frame.result?.thread?.id)
        send({
          id: 3,
          method: "turn/start",
          params: {
            threadId: frame.result.thread.id,
            input: [{ type: "text", text: prompt }],
          },
        });
      if (frame.method === "thread/tokenUsage/updated")
        usage.push(frame.params.tokenUsage.last.outputTokens);
      if (frame.error) {
        outcome = "protocol_error";
        stop();
      }
      if (frame.method === "turn/completed") {
        outcome = frame.params?.turn?.status || "unknown";
        setTimeout(stop, 20);
      }
    } else if (provider === "claude") {
      if (
        frame.type === "stream_event" &&
        frame.event?.type === "message_delta"
      )
        usage.push(frame.event.usage?.output_tokens);
      if (frame.type === "result")
        outcome = frame.is_error ? "failed" : "completed";
    } else {
      if (frame.type === "ready")
        send({
          v: 1,
          type: "execute",
          request_id: request,
          cwd: process.cwd(),
          prompt,
          ...(model
            ? {
                model: {
                  provider: model.split("/")[0],
                  id: model.split("/").slice(1).join("/"),
                },
              }
            : {}),
          mcp_servers: [],
        });
      if (frame.type === "usage") usage.push(frame.output_tokens);
      if (frame.type === "result") {
        outcome = frame.status;
      }
      if (frame.type === "protocol_error") {
        outcome = "protocol_error";
        stop();
      }
    }
  }),
);
if (provider === "codex")
  send({
    id: 1,
    method: "initialize",
    params: {
      clientInfo: { name: "agent_chat_metrics_verify", version: "1.0.0" },
    },
  });
if (provider === "claude") child.stdin.end();
const exit = await new Promise((resolve, reject) => {
  child.on("error", reject);
  child.on("close", (code, signal) => resolve({ code, signal }));
});
clearTimeout(timeout);
const rows = await new GenerationMetrics({
  root,
  owner: config.owner,
  workspaces: config.workspaces,
}).rows(config.owner, config.workspaces[0], task);
const valid =
  rows.length > 0 &&
  rows.every(
    (r) =>
      Number.isSafeInteger(r.input.output_tokens) &&
      r.input.output_tokens >= 0 &&
      r.input.decode_ms > 0,
  );
const output = rows.reduce((n, r) => n + (r.input.output_tokens || 0), 0);
const decode = rows.reduce((n, r) => n + (r.input.decode_ms || 0), 0);
const record = {
  provider,
  task,
  outcome,
  elapsed_ms: Date.now() - started,
  exit,
  stderrBytes,
  counts,
  reported_output_tokens: usage,
  samples: rows.map((r) => r.input),
  speed: valid ? output / (decode / 1000) : null,
  validated:
    outcome === "completed" &&
    valid &&
    usage.reduce((n, v) => n + (v || 0), 0) === output,
};
await writeFile(
  path.join(root, `verification-${provider}${withTool ? "-tool" : ""}.json`),
  JSON.stringify(record, null, 2),
  { mode: 0o600 },
);
console.log(JSON.stringify(record));
if (!record.validated) process.exitCode = 1;
