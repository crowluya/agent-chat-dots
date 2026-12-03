import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {
  parseGLM,
  parseCodex,
  parseDeepSeek,
  fetchQuota,
} from "../server/quota-providers.mjs";
import { QuotaService } from "../server/quota.mjs";
import { localQuotaCredentials } from "../server/quota-credentials.mjs";

const NOW = Date.parse("2026-10-20T02:00:00Z");
const balance = {
  is_available: true,
  balance_infos: [
    {
      currency: "CNY",
      total_balance: "15.35",
      granted_balance: "1.00",
      topped_up_balance: "14.35",
    },
  ],
};
const codex = {
  plan_type: "pro",
  rate_limit: {
    primary_window: {
      used_percent: 59,
      limit_window_seconds: 604800,
      reset_at: NOW / 1000 + 3600,
    },
    secondary_window: null,
  },
};
const glm = {
  code: 200,
  success: true,
  data: {
    level: "max",
    limits: [
      {
        type: "TOKENS_LIMIT",
        unit: 3,
        number: 5,
        percentage: 9,
        nextResetTime: NOW + 3600000,
      },
      {
        type: "TOKENS_LIMIT",
        unit: 6,
        number: 1,
        percentage: 28,
        nextResetTime: NOW + 2 * 86400000,
      },
      {
        type: "TIME_LIMIT",
        unit: 5,
        number: 1,
        percentage: 12,
        usage: 4000,
        currentValue: 481,
        remaining: 3519,
        nextResetTime: NOW + 7 * 86400000,
      },
    ],
  },
};
const output = (v, status = 200, headers) =>
  new Response(JSON.stringify(v), { status, headers });

test("GLM preserves actual windows, tool counts and absolute millisecond resets without inventing token quantities", () => {
  const result = parseGLM(glm, NOW);
  assert.deepEqual(
    result.windows.map((w) => [w.kind, w.windowMinutes, w.usedPercent]),
    [
      ["session", 300, 9],
      ["weekly", 10080, 28],
      ["monthly", 43200, 12],
    ],
  );
  assert.equal(result.windows[0].limitAmount, null);
  assert.equal(result.windows[0].unit, "quota");
  assert.equal(result.windows[2].usedAmount, 481);
  assert.equal(result.windows[2].remainingAmount, 3519);
  assert.equal(result.windows[2].unit, "calls");
  assert.equal(result.windows[0].resetsAt, "2026-10-20T03:00:00.000Z");
});
test("GLM unknown values stay unknown, true zero remains zero and implausible five-hour resets are discarded", () => {
  const root = structuredClone(glm);
  delete root.data.limits[0].percentage;
  root.data.limits[0].nextResetTime = NOW + 10 * 3600000;
  root.data.limits[1].percentage = 0;
  root.data.limits.push({ type: "future_limit" });
  const result = parseGLM(root, NOW);
  assert.equal(result.windows.length, 3);
  assert.equal(result.windows[0].usedPercent, null);
  assert.equal(result.windows[0].resetsAt, null);
  assert.equal(result.windows[1].usedPercent, 0);
  assert.throws(
    () => parseGLM({ code: 200, success: true, data: {} }),
    /parseFailure/,
  );
  assert.throws(() => parseGLM({ code: 1001, success: false }), /unauthorized/);
});
test("Codex classifies primary weekly windows by duration, omits absent five-hour windows and keeps unknown distinct from zero", () => {
  const result = parseCodex(codex);
  assert.equal(result.windows.length, 1);
  assert.equal(result.windows[0].kind, "weekly");
  assert.equal(result.windows[0].resetsAt, "2026-10-20T03:00:00.000Z");
  assert.equal(result.windows[0].limitAmount, null);
  const root = structuredClone(codex);
  root.rate_limit.secondary_window = {
    used_percent: 0,
    limit_window_seconds: 18000,
  };
  root.additional_rate_limits = [
    {
      limit_name: "Spark",
      rate_limit: {
        primary_window: { limit_window_seconds: 86400, reset_at: null },
      },
    },
  ];
  const windows = parseCodex(root).windows;
  assert.equal(windows[1].usedPercent, 0);
  assert.equal(windows[2].usedPercent, null);
  assert.equal(windows[2].resetsAt, null);
  assert.match(windows[2].label, /Spark/);
  assert.throws(() => parseCodex({ error: "upstream" }), /parseFailure/);
  assert.throws(
    () => parseCodex({ rate_limit: { primary_window: "changed-format" } }),
    /parseFailure/,
  );
});
test("DeepSeek preserves each currency and paid/granted composition, with no artificial percentage, counts or reset", () => {
  const root = structuredClone(balance);
  root.balance_infos.push({
    currency: "USD",
    total_balance: "0.00",
    granted_balance: "0",
    topped_up_balance: "0",
  });
  const result = parseDeepSeek(root);
  assert.deepEqual(
    result.balances.map((b) => [b.currency, b.amount]),
    [
      ["CNY", 15.35],
      ["USD", 0],
    ],
  );
  assert.equal(result.balances[0].paid, 14.35);
  assert.deepEqual(result.windows, []);
  assert.equal(
    parseDeepSeek({
      is_available: false,
      balance_infos: [{ currency: "CNY", total_balance: "-0.12" }],
    }).balances[0].amount,
    -0.12,
  );
  assert.throws(
    () =>
      parseDeepSeek({
        ...balance,
        balance_infos: [{ currency: "CNY", total_balance: "unknown" }],
      }),
    /parseFailure/,
  );
});

test("HTTP adapter uses fixed endpoints, bearer only, forbids redirects and sanitizes upstream errors", async () => {
  let request;
  const result = await fetchQuota(
    "codex",
    { token: "PRIVATE_TOKEN", accountId: "account-private" },
    {
      now: NOW,
      fetcher: async (url, options) => {
        request = { url, options };
        return output(codex);
      },
    },
  );
  assert.equal(result.windows[0].kind, "weekly");
  assert.equal(request.url, "https://chatgpt.com/backend-api/wham/usage");
  assert.equal(request.options.method, "GET");
  assert.equal(request.options.redirect, "error");
  assert.equal(
    request.options.headers["ChatGPT-Account-Id"],
    "account-private",
  );
  await assert.rejects(
    fetchQuota(
      "deepseek",
      { token: "SECRET" },
      {
        fetcher: async () =>
          output({ error: "SECRET echoed by upstream" }, 401),
      },
    ),
    { code: "unauthorized", message: "unauthorized" },
  );
  await assert.rejects(
    fetchQuota(
      "glm",
      { token: "SECRET" },
      { fetcher: async () => output({}, 403) },
    ),
    { code: "permissionDenied" },
  );
  await assert.rejects(
    fetchQuota(
      "deepseek",
      { token: "SECRET" },
      {
        now: NOW,
        fetcher: async () => output({}, 429, { "Retry-After": "120" }),
      },
    ),
    { code: "rateLimited", retryAfterMs: 120000 },
  );
  await assert.rejects(
    fetchQuota(
      "deepseek",
      { token: "SECRET" },
      {
        now: NOW,
        fetcher: async () =>
          output({}, 429, {
            "Retry-After": new Date(NOW + 180000).toUTCString(),
          }),
      },
    ),
    { code: "rateLimited", retryAfterMs: 180000 },
  );
  await assert.rejects(
    fetchQuota(
      "deepseek",
      { token: "SECRET" },
      { fetcher: async () => new Response("<!doctype html>challenge") },
    ),
    { code: "parseFailure" },
  );
  await assert.rejects(
    fetchQuota(
      "deepseek",
      { token: "SECRET" },
      {
        fetcher: async () => {
          throw new Error("network PRIVATE_TOKEN");
        },
      },
    ),
    { code: "networkFailure" },
  );
});
test("adapter aborts a hung read and bounds streamed upstream responses", async () => {
  await assert.rejects(
    fetchQuota(
      "deepseek",
      { token: "SECRET" },
      {
        timeoutMs: 10,
        fetcher: async (_url, { signal }) =>
          new Promise((_resolve, reject) => {
            // Keep the test alive: AbortSignal.timeout itself is unref'ed.
            const timer = setTimeout(
              () => reject(new Error("timeout failed")),
              1000,
            );
            signal.addEventListener("abort", () => {
              clearTimeout(timer);
              reject(signal.reason);
            });
          }),
      },
    ),
    { code: "networkFailure" },
  );
  await assert.rejects(
    fetchQuota(
      "deepseek",
      { token: "SECRET" },
      { fetcher: async () => new Response("x".repeat(1024 * 1024 + 1)) },
    ),
    { code: "parseFailure" },
  );
});

test("cache coalesces concurrent sessions and limits manual refresh, rate-limit backoff preserves stale values", async () => {
  let time = NOW,
    count = 0,
    mode = "ok";
  const service = new QuotaService({
    clock: () => time,
    credentials: async (p) =>
      p === "deepseek" ? { token: "secret-key" } : null,
    fetcher: async () => {
      count++;
      if (mode === "limit")
        return output({ leaked: "secret-key" }, 429, { "retry-after": "120" });
      if (mode === "auth") return output({}, 401);
      return output(balance);
    },
  });
  const results = await Promise.all(
    Array.from({ length: 12 }, () => service.snapshots("u", "w")),
  );
  assert.equal(count, 1);
  assert.deepEqual(results[0], results[11]);
  await service.snapshots("u", "w", { refresh: true });
  assert.equal(count, 1);
  time += 30001;
  mode = "limit";
  const stale = (await service.snapshots("u", "w", { refresh: true }))
    .providers[1];
  assert.equal(stale.state, "stale");
  assert.equal(stale.errorCode, "rateLimited");
  assert.equal(stale.balances[0].amount, 15.35);
  assert.equal(stale.fetchedAt, new Date(NOW).toISOString());
  assert.equal(stale.nextRefreshAt, new Date(time + 120000).toISOString());
  time += 119999;
  await service.snapshots("u", "w", { refresh: true });
  assert.equal(count, 2);
  time += 1;
  mode = "auth";
  const revoked = (await service.snapshots("u", "w")).providers[1];
  assert.equal(revoked.state, "unauthorized");
  assert.deepEqual(revoked.balances, []);
  assert(!JSON.stringify(results).includes("secret-key"));
});
test("cache re-reads credential references and drops old account data on rotation, removal and scope change", async () => {
  let key = "first";
  const calls = [];
  const service = new QuotaService({
    clock: () => NOW,
    credentials: async (p, u, w) =>
      p === "deepseek" && u === "owner" && w === "private" && key
        ? { token: key }
        : null,
    fetcher: async (_url, init) => {
      calls.push(init.headers.Authorization);
      return init.headers.Authorization.endsWith("first")
        ? output(balance)
        : output({}, 401);
    },
  });
  assert.equal(
    (await service.snapshots("owner", "private")).providers[1].state,
    "ok",
  );
  assert.equal(
    (await service.snapshots("other", "private")).providers[1].state,
    "unconfigured",
  );
  assert.equal(
    (await service.snapshots("owner", "other")).providers[1].state,
    "unconfigured",
  );
  assert.equal(calls.length, 1);
  key = "second";
  const rotated = (await service.snapshots("owner", "private")).providers[1];
  assert.equal(rotated.state, "unauthorized");
  assert.equal(rotated.fetchedAt, null);
  key = null;
  assert.equal(
    (await service.snapshots("owner", "private")).providers[1].state,
    "unconfigured",
  );
  assert.equal(calls.length, 2);
});
test("cache schedules reset-boundary refresh and treats absent provider windows as unsupported", async () => {
  const root = structuredClone(codex);
  root.rate_limit.primary_window.reset_at = NOW / 1000 + 20;
  const service = new QuotaService({
    clock: () => NOW,
    credentials: async (p) => (p === "codex" ? { token: "codex" } : null),
    fetcher: async () => output(root),
  });
  const value = (await service.snapshots("u", "w")).providers[2];
  assert.equal(value.nextRefreshAt, new Date(NOW + 50000).toISOString());
  root.rate_limit = null;
  const emptyService = new QuotaService({
    credentials: async (p) => (p === "codex" ? { token: "codex" } : null),
    fetcher: async () => output(root),
  });
  const empty = (await emptyService.snapshots("u", "w")).providers[2];
  assert.equal(empty.state, "unsupported");
  assert.deepEqual(empty.windows, []);
});

test("local credentials require both owner and workspace opt-in, only read allowed providers and never mutate native auth", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "quota-auth-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const opencode = path.join(dir, "config.json"),
    auth = path.join(dir, "auth.json");
  const raw = JSON.stringify({
    tokens: { access_token: "fake.access.token", account_id: "account" },
    last_refresh: "untouched",
  });
  await writeFile(auth, raw);
  await writeFile(
    opencode,
    JSON.stringify({
      provider: {
        glm: {
          options: {
            baseURL: "https://open.bigmodel.cn/api/anthropic/v1",
            apiKey: "glm-key",
          },
        },
        deepseek: {
          options: {
            baseURL: "https://api.deepseek.com/v1",
            apiKey: "{env:DEEPSEEK_TEST_KEY}",
          },
        },
      },
    }),
  );
  const env = {
    APP_QUOTA_USER_ID: "u",
    APP_QUOTA_WORKSPACE_IDS: "w",
    APP_QUOTA_OPENCODE_CONFIG: opencode,
    APP_QUOTA_CODEX_AUTH_FILE: auth,
    DEEPSEEK_TEST_KEY: "ds-key",
  };
  const credentials = localQuotaCredentials({ env });
  assert.equal(await credentials("codex", "other", "w"), null);
  assert.equal(await credentials("glm", "u", "other"), null);
  assert.equal((await credentials("glm", "u", "w")).region, "cn");
  assert.equal((await credentials("deepseek", "u", "w")).token, "ds-key");
  assert.equal((await credentials("codex", "u", "w")).accountId, "account");
  assert.equal(await readFile(auth, "utf8"), raw);
  assert.equal(
    await localQuotaCredentials({ env: {} })("codex", "u", "w"),
    null,
  );
  await writeFile(auth, JSON.stringify({ OPENAI_API_KEY: "sk-api-key" }));
  assert.equal(await credentials("codex", "u", "w"), null);
  const expired =
    "x." + Buffer.from(JSON.stringify({ exp: 1 })).toString("base64url") + ".x";
  await writeFile(auth, JSON.stringify({ tokens: { access_token: expired } }));
  await assert.rejects(credentials("codex", "u", "w"), {
    code: "unauthorized",
  });
  await writeFile(
    opencode,
    JSON.stringify({
      provider: {
        glm: {
          options: { baseURL: "https://proxy.example/v1", apiKey: "proxy-key" },
        },
      },
    }),
  );
  await assert.rejects(credentials("glm", "u", "w"), {
    code: "credentialUnreadable",
  });
});
