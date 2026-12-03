import path from "node:path";
import os from "node:os";
import { access, open } from "node:fs/promises";
import { constants } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const run = promisify(execFile);
const uuid = (value) =>
  typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9-]{27}$/i.test(value);

// This application-owned record contains a loopback health port and expected
// daemon identity only. It never contains a PAT or grants directory access.
async function machineConfig(file) {
  if (!file) return null;
  if (!path.isAbsolute(file)) throw Error("Invalid machine configuration path");
  let handle;
  try {
    handle = await open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.size > 8192 ||
      stat.mode & 0o022 ||
      (process.getuid && stat.uid !== process.getuid())
    )
      throw Error("Unsafe machine configuration");
    const config = JSON.parse(await handle.readFile("utf8"));
    if (
      config.version !== 1 ||
      !uuid(config.daemon_id) ||
      !Number.isInteger(config.health_port) ||
      config.health_port < 1 ||
      config.health_port > 65535
    )
      throw Error("Invalid machine configuration");
    return config;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  } finally {
    await handle?.close();
  }
}
export async function localFilesMachine({
  configPath,
  env = process.env,
  cwd,
} = {}) {
  try {
    const config = await machineConfig(
      env.APP_FILES_MACHINE_CONFIG || configPath,
    );
    const inheritedPort = env.MULTICA_DAEMON_PORT?.trim();
    // Never replace the daemon-injected context of an active task with a
    // different persisted port. Service processes may restore the known port.
    if (config && inheritedPort && inheritedPort !== String(config.health_port))
      return null;
    const childEnv =
      config && !inheritedPort
        ? { ...env, MULTICA_DAEMON_PORT: String(config.health_port) }
        : env;
    const installed = path.join(env.HOME || os.homedir(), ".local/bin/multica");
    let executable = env.APP_FILES_MULTICA_CLI;
    if (!executable) {
      try {
        await access(installed);
        executable = installed;
      } catch {
        executable = "multica";
      }
    }
    const { stdout } = await run(
      executable,
      ["daemon", "status", "--output", "json"],
      {
        timeout: 3000,
        maxBuffer: 128 * 1024,
        windowsHide: true,
        env: childEnv,
        ...(cwd ? { cwd } : {}),
      },
    );
    const value = JSON.parse(stdout);
    if (
      value.status !== "running" ||
      !uuid(value.daemon_id) ||
      !Array.isArray(value.workspaces) ||
      (config && value.daemon_id !== config.daemon_id)
    )
      return null;
    return value;
  } catch {
    return null;
  }
}
