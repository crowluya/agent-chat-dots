import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseDevin, fetchQuota } from "../server/quota-providers.mjs";
import { localQuotaCredentials } from "../server/quota-credentials.mjs";
import { QuotaService } from "../server/quota.mjs";
const fixture = (extra = {}) => ({
  userStatus: {
    email: "never-return@example.test",
    planStatus: {
      planInfo: { planName: "Pro" },
      dailyQuotaRemainingPercent: 80,
      weeklyQuotaRemainingPercent: 45,
      dailyQuotaResetAtUnix: "1793088000",
      weeklyQuotaResetAtUnix: "1793520000",
      availablePromptCredits: -1,
      ...extra,
    },
  },
});
const response = (data, status = 200) =>
  new Response(JSON.stringify(data), { status });
test("Devin keeps actual daily/weekly remaining windows, plan, resets and optional money distinct from legacy credits", () => {
  const value = parseDevin(fixture({ overageBalanceMicros: "1234567" }));
  assert.deepEqual(
    value.windows.map((w) => [w.kind, w.usedPercent]),
    [
      ["daily", 20],
      ["weekly", 55],
    ],
  );
  assert.equal(value.windows[0].resetsAt, "2026-10-27T08:00:00.000Z");
  assert.equal(value.plan, "Pro");
  assert.equal(value.balances[0].amount, 1.234567);
  assert.equal(value.credits, null);
  assert(!JSON.stringify(value).includes("never-return"));
  assert.equal(parseDevin(fixture()).balances.length, 0);
  assert.equal(
    parseDevin(fixture({ overageBalanceMicros: 0 })).balances[0].amount,
    0,
  );
});
test("Devin obeys hidden daily windows and proto3 omitted zero without inventing a weekly-from-daily window", () => {
  const v = fixture({ planInfo: { planName: "Max", hideDailyQuota: true } });
  delete v.userStatus.planStatus.weeklyQuotaRemainingPercent;
  const value = parseDevin(v);
  assert.equal(value.windows.length, 1);
  assert.equal(value.windows[0].kind, "weekly");
  assert.equal(value.windows[0].usedPercent, 100);
  delete v.userStatus.planStatus.weeklyQuotaResetAtUnix;
  assert.equal(parseDevin(v).windows.length, 0);
  const zero = fixture({
    dailyQuotaRemainingPercent: 0,
    weeklyQuotaRemainingPercent: 100,
  });
  assert.deepEqual(
    parseDevin(zero).windows.map((w) => w.usedPercent),
    [100, 0],
  );
  for (const bad of [-1, 101, "oops", null, {}])
    assert.throws(
      () => parseDevin(fixture({ weeklyQuotaRemainingPercent: bad })),
      { code: "parseFailure" },
    );
  assert.throws(() => parseDevin({}), { code: "parseFailure" });
});
test("Devin credentials are read-only, explicitly scoped and confined to the first-party origin", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devin-quota-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "credentials.toml");
  const text =
    'windsurf_api_key = "secret-key"\napi_server_url = "https://server.codeium.com"\n';
  await writeFile(file, text);
  const env = {
    APP_QUOTA_USER_ID: "owner",
    APP_QUOTA_WORKSPACE_IDS: "allowed",
    APP_QUOTA_DEVIN_CREDENTIALS_FILE: file,
  };
  const read = localQuotaCredentials({ env });
  assert.equal(await read("devin", "other", "allowed"), null);
  assert.equal(await read("devin", "owner", "foreign"), null);
  assert.deepEqual(await read("devin", "owner", "allowed"), {
    token: "secret-key",
  });
  assert.equal(await readFile(file, "utf8"), text);
  for (const raw of [
    text.replace("https://server.codeium.com", "https://evil.example"),
    text.replace(
      "https://server.codeium.com",
      "https://server.codeium.com/path",
    ),
    text + 'windsurf_api_key = "second"\n',
    "windsurf_api_key = malformed\n",
  ]) {
    await writeFile(file, raw);
    await assert.rejects(read("devin", "owner", "allowed"), {
      code: "credentialUnreadable",
    });
  }
  await writeFile(file, "# logged out\n");
  assert.equal(await read("devin", "owner", "allowed"), null);
});
test("Devin Connect quota query uses a fixed HTTPS origin, protected body and no redirect or bearer forwarding", async () => {
  const data = await fetchQuota(
    "devin",
    { token: "secret-key" },
    {
      fetcher: async (url, init) => {
        assert.equal(
          url,
          "https://server.codeium.com/exa.seat_management_pb.SeatManagementService/GetUserStatus",
        );
        assert.equal(init.method, "POST");
        assert.equal(init.redirect, "error");
        assert.equal(init.headers.Authorization, undefined);
        assert.equal(init.headers["Connect-Protocol-Version"], "1");
        assert.equal(JSON.parse(init.body).metadata.apiKey, "secret-key");
        return response(fixture());
      },
    },
  );
  assert.equal(data.plan, "Pro");
  assert(!JSON.stringify(data).includes("secret-key"));
  for (const [status, code] of [
    [401, "unauthorized"],
    [403, "permissionDenied"],
    [429, "rateLimited"],
    [503, "providerUnavailable"],
  ])
    await assert.rejects(
      fetchQuota(
        "devin",
        { token: "key" },
        { fetcher: async () => response({}, status) },
      ),
      { code },
    );
});
test("Devin caching shares concurrent work, retains stale data for transient failures and clears revoked or rotated credentials", async () => {
  let now = 0,
    token = "secret-key",
    mode = "ok",
    calls = 0;
  const service = new QuotaService({
    clock: () => now,
    credentials: async (p, u, w) =>
      p === "devin" && u === "owner" && w === "allowed" && token
        ? { token }
        : null,
    fetcher: async () => {
      calls++;
      return mode === "ok"
        ? response(fixture())
        : response({}, mode === "revoked" ? 401 : 503);
    },
  });
  const get = (refresh = false) =>
    service.snapshot("devin", "owner", "allowed", refresh);
  const values = await Promise.all(Array.from({ length: 5 }, () => get()));
  assert.equal(calls, 1);
  assert.equal(values[0].state, "ok");
  now = 31000;
  mode = "fail";
  assert.equal((await get(true)).state, "stale");
  assert.equal((await get()).windows.length, 2);
  assert.equal(calls, 2);
  assert.equal(
    (await service.snapshot("devin", "other", "allowed", false)).state,
    "unconfigured",
  );
  now = 62000;
  mode = "revoked";
  const denied = await get(true);
  assert.equal(denied.state, "unauthorized");
  assert.equal(denied.windows.length, 0);
  token = "new-key";
  mode = "ok";
  assert.equal((await get()).state, "ok");
  token = null;
  assert.equal((await get()).windows.length, 0);
});
