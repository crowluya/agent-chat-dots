#!/usr/bin/env node
import {
  access,
  chmod,
  mkdir,
  realpath,
  writeFile,
  copyFile,
  rename,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const owner = args.includes("--owner") ? option("--owner") : "";
const workspaces = args.includes("--workspace")
  ? option("--workspace").split(",")
  : [];
const commands = new Map([
  ["codex", "codex"],
  ["claude", "claude"],
  ["dsh", "dsh"],
  ["antigravity", "agy"],
]);
const providers = args.includes("--provider")
  ? [option("--provider")]
  : ["codex", "claude", "dsh"];
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
if (
  !UUID.test(owner) ||
  !workspaces.length ||
  !workspaces.every((s) => UUID.test(s)) ||
  !providers.every((provider) => commands.has(provider))
)
  throw new Error(
    "Usage: node scripts/telemetry/install.mjs --owner UUID --workspace UUID[,UUID] [--root DIR] [--provider codex|claude|dsh|antigravity]",
  );
const repo = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const root = path.resolve(
  args.includes("--root")
    ? option("--root")
    : path.join(repo, ".local/generation-metrics"),
);
const bin = path.join(root, "bin");
await mkdir(bin, { recursive: true, mode: 0o700 });
await chmod(root, 0o700);
// Immutable bundles keep registered profiles independent of a task checkout
// and let already-running tasks finish against their original plugin version.
const bundle = path.join(root, `runtime-${randomUUID()}`);
for (const dir of ["server", "scripts/telemetry"])
  await mkdir(path.join(bundle, dir), { recursive: true, mode: 0o700 });
for (const file of [
  "server/generation-metrics.mjs",
  "server/context-usage.mjs",
  "server/generation-adapters.mjs",
  "scripts/telemetry/client-wrapper.mjs",
  "scripts/telemetry/dsh-plugin.mjs",
])
  await copyFile(path.join(repo, file), path.join(bundle, file));
const executable = async (name) => {
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    const p = path.resolve(dir, name);
    try {
      await access(p, constants.X_OK);
      return await realpath(p);
    } catch {
      /* next PATH entry */
    }
  }
  throw new Error(`Missing provider executable: ${name}`);
};
const installed = [];
for (const provider of providers) {
  const configFile = path.join(bundle, `${provider}.json`);
  const target = await executable(commands.get(provider));
  const config = { owner, workspaces, provider, root, executable: target };
  if (provider === "dsh") {
    if (args.includes("--dsh-session-runtime")) {
      config.sessionRuntime = option("--dsh-session-runtime");
      if (!UUID.test(config.sessionRuntime))
        throw new Error("Invalid previous DSH runtime ID");
    }
    config.dshLlmModule = pathToFileURL(
      createRequire(target).resolve("@deepseek-ai/dsh-llm"),
    ).href;
    config.dshPatch = path.join(bundle, "dsh-metrics.patch.yml");
    await writeFile(
      config.dshPatch,
      `- insert:\n    - id: agent-chat-generation-metrics\n      name: ${JSON.stringify(path.join(bundle, "scripts/telemetry/dsh-plugin.mjs"))}\n`,
      { mode: 0o600 },
    );
  }
  await writeFile(configFile, JSON.stringify(config, null, 2), { mode: 0o600 });
  await chmod(configFile, 0o600);
  // Diagnostic copy is not the wrapper's configuration: running wrappers use
  // the immutable bundle copy, including an immutable DSH patch.
  const diagnostic = path.join(root, `.${provider}-${randomUUID()}.tmp`);
  await writeFile(diagnostic, JSON.stringify(config, null, 2), { mode: 0o600 });
  await rename(diagnostic, path.join(root, `${provider}.json`));
  const wrapper = path.join(bin, `agent-chat-${provider}`);
  const staging = `${wrapper}-${randomUUID()}.tmp`;
  await writeFile(
    staging,
    `#!/usr/bin/env node\nimport { main } from ${JSON.stringify(pathToFileURL(path.join(bundle, "scripts/telemetry/client-wrapper.mjs")).href)};\nawait main(${JSON.stringify(configFile)});\n`,
    { mode: 0o700 },
  );
  await chmod(staging, 0o700);
  await rename(staging, wrapper);
  installed.push({ provider, command: wrapper });
}
await writeFile(
  path.join(root, "gateway-env.json"),
  JSON.stringify(
    {
      APP_GENERATION_METRICS_DIR: root,
      APP_METRICS_USER_ID: owner,
      APP_METRICS_WORKSPACE_IDS: workspaces.join(","),
    },
    null,
    2,
  ),
  { mode: 0o600 },
);
console.log(JSON.stringify({ root, installed }, null, 2));
