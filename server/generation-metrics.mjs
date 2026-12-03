import { cleanContextUsage } from "./context-usage.mjs";
import { createHash, randomUUID } from "node:crypto";
import { constants, watch } from "node:fs";
import { mkdir, open, readdir, rename, lstat, unlink } from "node:fs/promises";
import path from "node:path";

const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const integer = (n) => Number.isSafeInteger(n) && n >= 0;
const MAX_BYTES = 256 * 1024;
const MAX_SAMPLES = 512;
const PROVIDERS = new Set(["codex", "claude", "dsh", "antigravity"]);
const hash = (s) => createHash("sha256").update(s).digest("hex");
export function metricContext(env = process.env) {
  const context = {
    user: env.APP_METRICS_USER_ID,
    workspace: env.MULTICA_WORKSPACE_ID,
    task: env.MULTICA_TASK_ID,
    agent: env.MULTICA_AGENT_ID,
  };
  return Object.values(context).every(
    (s) => typeof s === "string" && UUID.test(s),
  )
    ? context
    : null;
}
function validSample(s) {
  return (
    s &&
    typeof s.step_id === "string" &&
    s.step_id.length > 0 &&
    s.step_id.length <= 512 &&
    typeof s.attempt_id === "string" &&
    s.attempt_id.length > 0 &&
    s.attempt_id.length <= 512 &&
    (s.phase === undefined || ["generating", "complete"].includes(s.phase)) &&
    (integer(s.output_tokens) || s.output_tokens === null) &&
    (integer(s.decode_ms) || s.decode_ms === null)
  );
}
function cleanSample(s) {
  if (!validSample(s)) throw new Error("Invalid generation metric");
  return {
    version: 1,
    step_id: s.step_id,
    attempt_id: s.attempt_id,
    output_tokens: s.output_tokens,
    decode_ms: s.decode_ms,
    ...(s.phase ? { phase: s.phase } : {}),
    ...(cleanContextUsage(s.context_usage)
      ? { context_usage: cleanContextUsage(s.context_usage) }
      : {}),
    measurement:
      s.output_tokens === null || s.decode_ms === null
        ? "unavailable"
        : "observed",
  };
}
async function privateDirectory(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink() || info.mode & 0o077)
    throw new Error("Generation metrics directory must be private");
}

/** Private, atomic, numeric-only snapshots. No provider transcripts or tokens. */
export class MetricWriter {
  constructor({ root, context, provider, run = randomUUID() }) {
    if (
      !context ||
      !Object.values(context).every((s) => UUID.test(s)) ||
      !PROVIDERS.has(provider) ||
      !UUID.test(run)
    )
      throw new Error("Invalid metrics identity");
    this.root = path.resolve(root);
    this.context = context;
    this.provider = provider;
    this.run = run;
    this.samples = new Map();
    this.pending = Promise.resolve();
    this.failed = false;
  }
  record(sample) {
    if (this.failed) return this.pending;
    const value = cleanSample(sample);
    this.samples.set(JSON.stringify([value.step_id, value.attempt_id]), value);
    if (this.samples.size > MAX_SAMPLES) {
      // Overflow invalidates the run rather than silently showing a partial speed.
      this.samples.clear();
      this.samples.set("overflow", {
        version: 1,
        step_id: "overflow",
        attempt_id: "overflow",
        output_tokens: null,
        decode_ms: null,
      });
      this.failed = true;
    }
    return this.flush();
  }
  flush() {
    // Coalesce writes: only the latest snapshot is serialized on this chain.
    if (this.scheduled) return this.pending;
    this.scheduled = true;
    this.pending = this.pending
      .catch(() => {})
      .then(async () => {
        this.scheduled = false;
        const { user, workspace, task } = this.context;
        const dir = path.join(this.root, user, workspace, task);
        for (const p of [
          this.root,
          path.join(this.root, user),
          path.join(this.root, user, workspace),
          dir,
        ])
          await privateDirectory(p);
        const data = JSON.stringify({
          version: 1,
          ...this.context,
          provider: this.provider,
          run: this.run,
          samples: [...this.samples.values()],
        });
        if (Buffer.byteLength(data) > MAX_BYTES)
          throw new Error("Metrics snapshot too large");
        const temporary = path.join(dir, `.${this.run}-${randomUUID()}.tmp`);
        const handle = await open(temporary, "wx", 0o600);
        try {
          await handle.writeFile(data);
        } finally {
          await handle.close();
        }
        try {
          await rename(temporary, path.join(dir, `${this.run}.json`));
        } finally {
          await unlink(temporary).catch(() => {});
        }
      });
    return this.pending;
  }
  async close() {
    await this.pending;
  }
}

export class GenerationMetrics {
  constructor({
    root = process.env.APP_GENERATION_METRICS_DIR,
    owner = process.env.APP_METRICS_USER_ID,
    workspaces = (process.env.APP_METRICS_WORKSPACE_IDS || "")
      .split(",")
      .filter(Boolean),
  } = {}) {
    this.root = root && path.resolve(root);
    this.owner = owner;
    this.workspaces = workspaces;
  }
  async subscribe(user, workspace, changed, failed) {
    if (
      !this.root ||
      user !== this.owner ||
      !this.workspaces.includes(workspace)
    )
      return null;
    try {
      // Watch the private root so a task's first atomic write is observable even
      // before its directory exists. No transcript or credentials are watched.
      await privateDirectory(this.root);
      const watcher = watch(this.root, { recursive: true }, (_event, name) => {
        const parts = String(name || "").split(path.sep);
        if (
          parts.length !== 4 ||
          parts[0] !== user ||
          parts[1] !== workspace ||
          !UUID.test(parts[2]) ||
          !/^[a-f0-9-]{36}\.json$/i.test(parts[3])
        )
          return;
        changed(parts[2]);
      });
      watcher.on("error", failed);
      return () => watcher.close();
    } catch {
      return null; // Unsupported watchers keep the existing REST fallback.
    }
  }
  async rows(user, workspace, task) {
    if (
      !this.root ||
      user !== this.owner ||
      !this.workspaces.includes(workspace) ||
      ![user, workspace, task].every(
        (id) => typeof id === "string" && UUID.test(id),
      )
    )
      return [];
    const dir = path.join(this.root, user, workspace, task);
    try {
      for (const p of [
        this.root,
        path.join(this.root, user),
        path.join(this.root, user, workspace),
        dir,
      ]) {
        const info = await lstat(p);
        if (!info.isDirectory() || info.isSymbolicLink() || info.mode & 0o077)
          return [];
      }
      const files = (await readdir(dir))
        .filter((s) => /^[a-f0-9-]{36}\.json$/i.test(s))
        .sort();
      if (files.length > 64) throw new Error("Too many metric runs");
      const rows = [];
      for (const name of files) {
        const f = await open(
          path.join(dir, name),
          constants.O_RDONLY | constants.O_NOFOLLOW,
        );
        let value;
        try {
          const info = await f.stat();
          if (!info.isFile() || info.mode & 0o077 || info.size > MAX_BYTES)
            throw new Error("Unsafe metrics file");
          value = JSON.parse(await f.readFile("utf8"));
        } finally {
          await f.close();
        }
        if (
          value.version !== 1 ||
          value.user !== user ||
          value.workspace !== workspace ||
          value.task !== task ||
          !UUID.test(value.agent) ||
          value.run + ".json" !== name ||
          !PROVIDERS.has(value.provider) ||
          !Array.isArray(value.samples) ||
          value.samples.length > MAX_SAMPLES
        )
          throw new Error("Invalid metrics file");
        for (const s of value.samples) {
          if (s.version !== 1) throw new Error("Unknown metric sample version");
          const sample = cleanSample(s);
          // Stable negative IDs stay outside the native transcript cursor namespace.
          const key = hash(
            JSON.stringify([value.run, sample.step_id, sample.attempt_id]),
          );
          rows.push({
            task_id: task,
            seq: -Number.parseInt(key.slice(0, 12), 16) - 1,
            type: "generation_metrics",
            input: {
              ...sample,
              attempt_id: `${value.run}:${sample.attempt_id}`,
            },
          });
        }
      }
      return rows;
    } catch (error) {
      if (error.code === "ENOENT") return [];
      // Do not turn telemetry failures into failed chat requests or partial speeds.
      return [
        {
          task_id: task,
          seq: -Number.MAX_SAFE_INTEGER,
          type: "generation_metrics",
          input: {
            version: 1,
            step_id: "unavailable",
            attempt_id: "unavailable",
            output_tokens: null,
            decode_ms: null,
          },
        },
      ];
    }
  }
}
