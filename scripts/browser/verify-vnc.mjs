// Requires a built dist/ and playwright-cli. Owns and closes its isolated services.
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { once } from "node:events";
import path from "node:path";

const run = promisify(execFile),
  session = `vnc-check-${process.pid}`;
const output = path.resolve(`.local/vnc-verification-${Date.now()}`);
await mkdir(output, { recursive: true });
const child = spawn(
  process.execPath,
  ["scripts/browser/vnc-fixture-server.mjs"],
  { stdio: ["ignore", "pipe", "pipe"] },
);
let log = "",
  errorLog = "",
  started = false,
  opened = false;
child.stderr.on("data", (chunk) => {
  errorLog += chunk;
});
const cli = async (...args) => {
  const result = await run("playwright-cli", [`-s=${session}`, ...args], {
    timeout: 90000,
    maxBuffer: 2 * 1024 * 1024,
  });
  if (result.stdout.includes("### Error")) throw Error(result.stdout);
  return result.stdout;
};
try {
  const info = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("Fixture startup timed out")),
      10000,
    );
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (!started) reject(Error(`Fixture exited ${code}: ${errorLog}`));
    });
    child.stdout.on("data", (chunk) => {
      log += chunk;
      const line = log.split("\n").find((s) => s.startsWith("{"));
      if (!line) return;
      try {
        const parsed = JSON.parse(line);
        started = true;
        clearTimeout(timer);
        resolve(parsed);
      } catch {}
    });
  });
  const template = await readFile("scripts/browser/vnc-check.js", "utf8");
  const code = template
    .replace(
      JSON.stringify("__VNC_FIXTURE_CONTROLS__"),
      JSON.stringify(info.controls),
    )
    .replace(JSON.stringify("__VNC_OUTPUT__"), JSON.stringify(output))
    .replace(
      JSON.stringify("__VNC_SECURE_ORIGIN__"),
      JSON.stringify(process.env.VNC_SECURE_ORIGIN || new URL(info.url).origin),
    )
    .trim()
    .replace(/;$/, "");
  const script = path.join(output, "check.js");
  await writeFile(script, code);
  const config = path.join(output, "browser.json");
  await writeFile(
    config,
    JSON.stringify({
      browser: {
        launchOptions: {
          args: [
            "--host-resolver-rules=MAP vnc-fixture.test 127.0.0.1",
            "--no-proxy-server",
          ],
        },
      },
    }),
  );
  opened = true;
  const openLog = await cli(
    "open",
    process.env.VNC_SECURE_ORIGIN || info.url,
    `--config=${config}`,
  );
  await writeFile(path.join(output, "open.log"), openLog);
  const result = await cli("run-code", `--filename=${script}`);
  await writeFile(path.join(output, "cli-result.log"), result);
  const resultLine = result.split("\n")[1],
    checks = JSON.parse(resultLine);
  if (!checks.results?.length || checks.pageErrors.length)
    throw Error("Browser checks did not pass");
  await writeFile(
    path.join(output, "result.json"),
    JSON.stringify(checks, null, 2) + "\n",
  );
  console.log(
    JSON.stringify({
      passed: true,
      checks: checks.results.length,
      artifacts: output,
    }),
  );
} finally {
  try {
    if (opened) await cli("close");
  } finally {
    if (child.exitCode === null) {
      const stopped = once(child, "exit");
      const timer = setTimeout(() => child.kill("SIGKILL"), 10000);
      child.kill("SIGTERM");
      try {
        await stopped;
      } finally {
        clearTimeout(timer);
      }
    }
  }
  await writeFile(path.join(output, "fixture.log"), log + errorLog);
}
