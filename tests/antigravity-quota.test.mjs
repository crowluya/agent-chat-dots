import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseAntigravityQuota } from "../server/antigravity-quota.mjs";
import { localQuotaCredentials } from "../server/quota-credentials.mjs";
import { QuotaService } from "../server/quota.mjs";

const reset = "2026-11-23T15:00:00+08:00";
const report = (buckets) => ({
  status: "SUCCESS",
  command: {
    name: "usage",
    data: { groups: [{ name: "Gemini Pro", buckets }] },
  },
});
const usage = report([
  {
    id: "private-bucket-key",
    name: "Short quota",
    window: "5h",
    remaining_fraction: 0,
  },
  {
    name: "Weekly quota",
    window: "7d",
    remaining_fraction: 0.75,
    reset_time: reset,
  },
  { name: "Requests", remaining_amount: 0 },
  { name: "Inactive", disabled: true, remaining_fraction: 0 },
  { name: "No data" },
]);

test("Antigravity reads explicit amounts and fractions from the CLI usage command", () => {
  const windows = parseAntigravityQuota(usage).windows;
  assert.deepEqual(
    windows.map(({ label, kind, usedPercent, remainingAmount, resetsAt }) => [
      label,
      kind,
      usedPercent,
      remainingAmount,
      resetsAt,
    ]),
    [
      ["Gemini Pro · 5 小时窗口", "session", 100, null, null],
      ["Gemini Pro · 周窗口", "weekly", 25, null, "2026-11-23T07:00:00.000Z"],
      ["Gemini Pro · Requests", "other", null, 0, null],
    ],
  );
  assert(!JSON.stringify(windows).includes("private-bucket-key"));
  assert.deepEqual(parseAntigravityQuota(report([])).windows, []);
  assert.deepEqual(
    parseAntigravityQuota(report([{ name: "Reset only", reset_time: reset }]))
      .windows[0].usedPercent,
    null,
  );
});

test("Antigravity rejects incompatible JSON and invalid reported values", () => {
  for (const input of [
    { groups: [] },
    { command: { name: "credits", data: { groups: [] } } },
    report([{ name: "Window", remaining_fraction: 1.5 }]),
    report([{ name: "Window", remaining_amount: -2 }]),
    report([{ name: "Window", reset_time: "2026-11-23 15:00" }]),
    report([{ name: "Window", remaining_fraction: "0" }]),
  ]) {
    assert.throws(() => parseAntigravityQuota(input), { code: "parseFailure" });
  }
});

async function harness(t, timeoutMs = 8000) {
  const home = await mkdtemp(path.join(os.tmpdir(), "agy-quota-test-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const executable = path.join(home, "agy");
  const env = {
    APP_QUOTA_USER_ID: "owner",
    APP_QUOTA_WORKSPACE_IDS: "workspace",
    APP_QUOTA_ANTIGRAVITY_BIN: executable,
    APP_QUOTA_ANTIGRAVITY_HOME: home,
  };
  const bin = async (script) =>
    writeFile(
      executable,
      `#!${process.execPath}\n` +
        'const fs = require("node:fs");\n' +
        'fs.appendFileSync(process.env.HOME + "/calls", JSON.stringify(process.argv.slice(2)) + "\\n");\n' +
        script,
      { mode: 0o700 },
    );
  let now = Date.now();
  return {
    bin,
    advance: (ms) => {
      now += ms;
    },
    calls: async () =>
      (await readFile(path.join(home, "calls"), "utf8"))
        .trim()
        .split("\n")
        .map(JSON.parse),
    service: new QuotaService({
      credentials: localQuotaCredentials({ env, home }),
      clock: () => now,
      timeoutMs,
    }),
  };
}

const fetchOwner = (service, refresh = false) =>
  service.snapshot("antigravity", "owner", "workspace", refresh);

test("Antigravity executes the fixed query only for the bound scope and merges concurrent refreshes", async (t) => {
  const h = await harness(t);
  await h.bin(`console.log(${JSON.stringify(JSON.stringify(usage))})`);
  for (const [user, workspace] of [
    ["other", "workspace"],
    ["owner", "other"],
  ]) {
    const denied = await h.service.snapshot(
      "antigravity",
      user,
      workspace,
      true,
    );
    assert.equal(denied.state, "unconfigured");
    assert.deepEqual(denied.windows, []);
  }
  await assert.rejects(h.calls, { code: "ENOENT" });
  const [a, b] = await Promise.all([
    fetchOwner(h.service),
    fetchOwner(h.service, true),
  ]);
  assert.deepEqual(a, b);
  assert.equal(a.state, "ok");
  assert.equal(a.windows.length, 3);
  assert.deepEqual(await h.calls(), [
    ["--print", "/usage", "--output-format", "json", "--log-file", os.devNull],
  ]);
  await fetchOwner(h.service, true);
  assert.equal((await h.calls()).length, 1);
  h.advance(30001);
  await fetchOwner(h.service, true);
  assert.equal((await h.calls()).length, 2);
});

test("Antigravity stops the OAuth wait and drops previously synced data after sign-out", async (t) => {
  const h = await harness(t);
  await h.bin(`console.log(${JSON.stringify(JSON.stringify(usage))})`);
  assert.equal((await fetchOwner(h.service)).state, "ok");
  h.advance(30001);
  await h.bin(`
    process.stderr.write("Authentication required. ");
    process.stderr.write("Please visit the URL to log in: test-private-oauth-url");
    setInterval(() => {}, 1000);
  `);
  const signedOut = await fetchOwner(h.service, true);
  assert.equal(signedOut.state, "unauthorized");
  assert.equal(signedOut.errorCode, "antigravityLoginRequired");
  assert.equal(signedOut.fetchedAt, null);
  assert.deepEqual(signedOut.windows, []);
  assert(!JSON.stringify(signedOut).includes("test-private-oauth-url"));
});

test("Antigravity reports missing CLI, timeout and unavailable quota without leaking output", async (t) => {
  const h = await harness(t, 3000);
  assert.equal(
    (await fetchOwner(h.service)).errorCode,
    "antigravityCliUnavailable",
  );
  h.advance(30001);
  await h.bin("setInterval(() => {}, 1000);");
  const timeout = await fetchOwner(h.service, true);
  assert.equal(timeout.errorCode, "networkFailure");
  assert.deepEqual(timeout.windows, []);
  h.advance(60001);
  await h.bin(
    'console.error("no quota summary is available for this account"); process.exit(1);',
  );
  assert.equal((await fetchOwner(h.service, true)).state, "unsupported");
});
