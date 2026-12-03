import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { QuotaError } from "./quota-providers.mjs";

const MAX_OUTPUT = 256 * 1024;
const AUTH_REQUIRED =
  /authentication (?:required|failed|timed out)|not signed in|please (?:log|sign) in|\b(?:401|unauthenticated|invalid_grant)\b/i;
const NO_QUOTA = /no quota summary is available for this account/i;
const RATE_LIMIT = /\b(?:429|resource_exhausted)\b|too many requests/i;

const windowKinds = new Map([
  ["5h", ["session", 300, "5 小时窗口"]],
  ["5 hours", ["session", 300, "5 小时窗口"]],
  ["7d", ["weekly", 10080, "周窗口"]],
  ["1 week", ["weekly", 10080, "周窗口"]],
  ["weekly", ["weekly", 10080, "周窗口"]],
]);

function parseError() {
  throw new QuotaError("parseFailure");
}
function label(text) {
  return typeof text === "string" &&
    text.trim() &&
    text.length <= 120 &&
    !/[\x00-\x1f\x7f]/.test(text)
    ? text.trim()
    : null;
}
function resetTime(value) {
  if (value == null || value === "") return null;
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  )
    parseError();
  const time = Date.parse(value);
  if (!Number.isFinite(time)) parseError();
  return new Date(time).toISOString();
}

export function parseAntigravityQuota(root) {
  const groups = root?.command?.data?.groups;
  if (root?.command?.name !== "usage" || !Array.isArray(groups)) parseError();
  const windows = new Map();
  for (const group of groups) {
    const groupName = label(group?.name);
    if (!groupName || !Array.isArray(group.buckets)) parseError();
    for (const bucket of group.buckets) {
      if (bucket?.disabled === true) continue;
      const bucketName = label(bucket?.name);
      const windowName = label(bucket?.window);
      if (!bucketName) parseError();
      const fraction = bucket.remaining_fraction ?? null;
      const amount = bucket.remaining_amount ?? null;
      if (
        (fraction !== null &&
          (!Number.isFinite(fraction) || fraction < 0 || fraction > 1)) ||
        (amount !== null && (!Number.isSafeInteger(amount) || amount < 0))
      )
        parseError();
      const resetsAt = resetTime(bucket.reset_time);
      if (fraction === null && amount === null && !resetsAt) continue;
      const period = windowKinds.get(windowName?.toLowerCase());
      const id = createHash("sha256")
        .update(
          JSON.stringify([groupName, bucket.id ?? bucketName, windowName]),
        )
        .digest("hex")
        .slice(0, 16);
      if (windows.has(id)) parseError();
      windows.set(id, {
        id: "antigravity-" + id,
        label: `${groupName} · ${period?.[2] ?? windowName ?? bucketName}`,
        kind: period?.[0] ?? "other",
        windowMinutes: period?.[1] ?? null,
        usedPercent: fraction === null ? null : (1 - fraction) * 100,
        usedAmount: null,
        limitAmount: null,
        remainingAmount: amount,
        unit: "quota",
        resetsAt,
      });
    }
  }
  return {
    plan: null,
    windows: [...windows.values()],
    balances: [],
    credits: null,
    available: null,
  };
}

function runUsage({ executable, home }, cwd, timeout) {
  return new Promise((resolve, reject) => {
    let authPrompt = false;
    let authOutput = "";
    const child = execFile(
      executable,
      [
        "--print",
        "/usage",
        "--output-format",
        "json",
        "--log-file",
        os.devNull,
      ],
      {
        cwd,
        env: {
          HOME: home,
          PATH: path.dirname(executable) + path.delimiter + "/usr/bin:/bin",
          LANG: "en_US.UTF-8",
          AGY_CLI_DISABLE_AUTO_UPDATE: "1",
        },
        timeout,
        maxBuffer: MAX_OUTPUT,
        killSignal: "SIGKILL",
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (authPrompt || (error && AUTH_REQUIRED.test(stdout + stderr))) {
          reject(new QuotaError("antigravityLoginRequired"));
        } else if (!error) {
          resolve(stdout);
        } else if (NO_QUOTA.test(stdout + stderr)) {
          reject(new QuotaError("antigravityQuotaUnavailable"));
        } else if (RATE_LIMIT.test(stdout + stderr)) {
          reject(new QuotaError("rateLimited", 60000));
        } else {
          reject(
            new QuotaError(
              ["ENOENT", "EACCES", "ENOTDIR"].includes(error.code)
                ? "antigravityCliUnavailable"
                : error.killed
                  ? "networkFailure"
                  : "providerUnavailable",
            ),
          );
        }
      },
    );
    child.stdin.end();
    const abortLogin = (chunk) => {
      // The CLI writes an OAuth prompt before waiting for input. Keep its URL
      // private and exit without interacting with the login flow.
      authOutput += chunk;
      if (
        /Authentication required\. Please visit the URL to log in/i.test(
          authOutput,
        )
      ) {
        authPrompt = true;
        child.kill("SIGKILL");
      }
      authOutput = authOutput.slice(-1024);
    };
    child.stdout.on("data", abortLogin);
    child.stderr.on("data", abortLogin);
  });
}

export async function fetchAntigravityQuota(credential, timeoutMs) {
  if (process.platform === "win32")
    throw new QuotaError("antigravityCliUnavailable");
  const cwd = await mkdtemp(path.join(os.tmpdir(), "agent-chat-quota-"));
  try {
    const output = await runUsage(credential, cwd, timeoutMs);
    let report;
    try {
      report = JSON.parse(output);
    } catch {
      parseError();
    }
    return parseAntigravityQuota(report);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
