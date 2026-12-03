import test from "node:test";
import assert from "node:assert/strict";
import {
  parseCodexResetCards,
  fetchQuota,
} from "../server/quota-providers.mjs";
import { QuotaService } from "../server/quota.mjs";

const NOW = Date.parse("2026-10-20T02:00:00Z");
const CARD = {
  id: "private-redemption-id",
  reset_type: "codex_rate_limits",
  status: "available",
  granted_at: "2026-09-29T19:37:10.594786Z",
  expires_at: "2026-10-29T19:37:10.594786Z",
};
const CARDS = {
  available_count: 2,
  credits: [
    CARD,
    {
      ...CARD,
      id: "private-second-id",
      expires_at: "2026-11-06T23:58:47.772199Z",
    },
  ],
};
const USAGE = {
  plan_type: "pro",
  rate_limit: {
    primary_window: {
      used_percent: 61,
      limit_window_seconds: 604800,
      reset_at: NOW / 1000 + 5000,
    },
  },
};
const output = (data, status = 200, headers) =>
  Response.json(data, { status, headers });
const isReset = (url) => String(url).endsWith("/rate-limit-reset-credits");
const codexOnly = async (p, user, workspace) =>
  p === "codex" && user === "owner" && workspace === "allowed"
    ? { token: "codex-secret", accountId: "private-account" }
    : null;
const codexResult = async (service, refresh = false) =>
  (await service.snapshots("owner", "allowed", { refresh })).providers[2];

test("reset cards preserve authoritative zero/count, statuses and UTC expiry without exposing redemption identifiers", () => {
  const result = parseCodexResetCards(CARDS).resetCardData;
  assert.equal(result.availableCount, 2);
  assert.equal(result.cards[0].type, "codex_rate_limits");
  assert.equal(result.cards[0].expiresAt, "2026-10-29T19:37:10.594Z");
  assert(!JSON.stringify(result).includes("private-redemption-id"));
  assert.deepEqual(
    parseCodexResetCards({ available_count: 0, credits: [] }).resetCardData,
    { availableCount: 0, cards: [] },
  );
  // The counter can include records omitted from the list: never infer 0
  // simply because there are no matching `available` records in this page.
  const future = parseCodexResetCards({
    available_count: 1,
    credits: [{ status: "future_status", expires_at: "invalid" }],
  }).resetCardData;
  assert.equal(future.availableCount, 1);
  assert.equal(future.cards[0].status, "unknown");
  assert.equal(future.cards[0].expiresAt, null);
  for (const bad of [
    { credits: [] },
    { available_count: -1, credits: [] },
    { available_count: 1.5, credits: [] },
    { available_count: null, credits: [] },
    { available_count: 0 },
  ])
    assert.throws(() => parseCodexResetCards(bad), /parseFailure/);
});
test("reset-card adapter only performs the fixed read-only GET, with beta headers and bounded existing HTTP policy", async () => {
  let call;
  const result = await fetchQuota(
    "codex-reset",
    { token: "secret", accountId: "account" },
    {
      fetcher: async (url, init) => {
        call = { url, ...init };
        return output(CARDS);
      },
    },
  );
  assert.equal(
    call.url,
    "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits",
  );
  assert.equal(call.method, "GET");
  assert.equal(call.redirect, "error");
  assert.equal(call.headers["OpenAI-Beta"], "codex-1");
  assert.equal(call.headers.originator, "Codex Desktop");
  assert.equal(call.headers["ChatGPT-Account-Id"], "account");
  assert.equal(result.resetCardData.availableCount, 2);
  await assert.rejects(
    fetchQuota(
      "codex-reset",
      { token: "secret" },
      { fetcher: async () => output({ echo: "secret" }, 401) },
    ),
    { code: "unauthorized", message: "unauthorized" },
  );
});
test("usage and cards query independently: each remains visible when the other fails", async () => {
  let cardCalls = 0,
    usageCalls = 0;
  const service = new QuotaService({
    clock: () => NOW,
    credentials: codexOnly,
    fetcher: async (url) => {
      if (isReset(url)) {
        cardCalls++;
        return output(CARDS);
      }
      usageCalls++;
      return output({}, 503);
    },
  });
  const result = await codexResult(service);
  assert.equal(result.state, "error");
  assert.equal(result.resetCards.state, "ok");
  assert.equal(result.resetCards.availableCount, 2);
  assert.equal(cardCalls, 1);
  assert.equal(usageCalls, 1);
  const other = new QuotaService({
    clock: () => NOW,
    credentials: codexOnly,
    fetcher: async (url) => (isReset(url) ? output({}, 404) : output(USAGE)),
  });
  const missing = await codexResult(other);
  assert.equal(missing.state, "ok");
  assert.equal(missing.windows[0].usedPercent, 61);
  assert.equal(missing.resetCards.state, "error");
  assert.equal(missing.resetCards.availableCount, null);
});
test("reset cards coalesce concurrent reads and keep independent backoff, stale timestamps and recovery", async () => {
  let now = NOW,
    mode = "ok",
    cardCalls = 0,
    usageCalls = 0;
  const service = new QuotaService({
    clock: () => now,
    credentials: codexOnly,
    fetcher: async (url) => {
      if (!isReset(url)) {
        usageCalls++;
        return output(USAGE);
      }
      cardCalls++;
      return mode === "ok"
        ? output(CARDS)
        : mode === "zero"
          ? output({ available_count: 0, credits: [] })
          : output({}, 429, { "Retry-After": "120" });
    },
  });
  await Promise.all(Array.from({ length: 8 }, () => codexResult(service)));
  assert.equal(cardCalls, 1);
  assert.equal(usageCalls, 1);
  now += 30001;
  mode = "limit";
  const stale = await codexResult(service, true);
  assert.equal(stale.state, "ok");
  assert.equal(stale.resetCards.state, "stale");
  assert.equal(stale.resetCards.availableCount, 2);
  assert.equal(stale.resetCards.fetchedAt, new Date(NOW).toISOString());
  assert.equal(
    stale.resetCards.nextRefreshAt,
    new Date(now + 120000).toISOString(),
  );
  now += 60000;
  await codexResult(service, true);
  assert.equal(cardCalls, 2);
  assert.equal(usageCalls, 3);
  now += 60000;
  mode = "zero";
  const recovered = await codexResult(service);
  assert.equal(recovered.resetCards.state, "ok");
  assert.equal(recovered.resetCards.availableCount, 0);
  assert.equal(recovered.resetCards.isStale, false);
  assert.deepEqual(recovered.resetCards.cards, []);
});
test("both Codex queries use one credential read, clear card data on rotation/revocation and respect scope isolation", async () => {
  let now = NOW,
    token = "first",
    credentialReads = 0,
    mode = "ok";
  const calls = [];
  const service = new QuotaService({
    clock: () => now,
    credentials: async (p, user, workspace) => {
      if (p !== "codex") return null;
      credentialReads++;
      return user === "owner" && workspace === "allowed" && token
        ? { token }
        : null;
    },
    fetcher: async (url, init) => {
      calls.push([url, init.headers.Authorization]);
      return mode === "ok"
        ? output(isReset(url) ? CARDS : USAGE)
        : output({}, 401);
    },
  });
  const result = await codexResult(service);
  assert.equal(credentialReads, 1);
  assert(calls.every(([, auth]) => auth === "Bearer first"));
  assert.equal(result.resetCards.availableCount, 2);
  const wrongUser = await service.snapshots("other", "allowed");
  const wrongWorkspace = await service.snapshots("owner", "other");
  assert.equal(wrongUser.providers[2].resetCards.state, "unconfigured");
  assert.equal(wrongWorkspace.providers[2].resetCards.availableCount, null);
  assert.equal(calls.length, 2);
  token = "second";
  mode = "auth";
  const rotated = await codexResult(service);
  assert.equal(rotated.resetCards.state, "unauthorized");
  assert.equal(rotated.resetCards.availableCount, null);
  assert.deepEqual(rotated.resetCards.cards, []);
  token = null;
  assert.equal((await codexResult(service)).resetCards.state, "unconfigured");
  assert.equal(calls.length, 4);
});
test("card expiry schedules its own refresh without delaying the weekly usage cache", async () => {
  const cards = {
    available_count: 1,
    credits: [{ ...CARD, expires_at: new Date(NOW + 20000).toISOString() }],
  };
  const service = new QuotaService({
    clock: () => NOW,
    credentials: codexOnly,
    fetcher: async (url) => output(isReset(url) ? cards : USAGE),
  });
  const result = await codexResult(service);
  assert.equal(
    result.resetCards.nextRefreshAt,
    new Date(NOW + 50000).toISOString(),
  );
  assert.equal(result.nextRefreshAt, new Date(NOW + 300000).toISOString());
});
