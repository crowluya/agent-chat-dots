import test from "node:test";
import assert from "node:assert/strict";
import {
  resetCountdown,
  remainingPercent,
  quotaDate,
  quotaSummary,
  needsAttention,
  type ProviderQuota,
} from "../src/quota-model.ts";

test("quota reset labels use absolute elapsed time across timezone and DST boundaries", () => {
  const now = Date.parse("2026-11-01T05:30:00Z");
  assert.equal(
    resetCountdown("2026-11-01T01:30:00-05:00", now),
    "1 小时 0 分后重置",
  );
  assert.equal(
    resetCountdown("2026-11-01T05:29:59Z", now),
    "已到重置时间，等待同步",
  );
  assert.equal(resetCountdown(null, now), "未返回重置时间");
  assert.equal(resetCountdown("not-a-date", now), "未返回重置时间");
  assert.equal(
    resetCountdown("2026-11-02T06:30:00Z", now),
    "1 天 1 小时后重置",
  );
  assert.notEqual(quotaDate("2026-11-01T06:30:00Z"), "尚未同步");
});
test("summary counts windows and accounts, never combines balances or averages incompatible percentages", () => {
  const now = Date.parse("2026-10-20T00:00:00Z");
  const base = {
    state: "ok",
    available: true,
    windows: [],
    balances: [],
  } as unknown as ProviderQuota;
  const values = [
    {
      ...base,
      windows: [
        { usedPercent: 85, resetsAt: "2026-10-20T01:00:00Z" },
        { usedPercent: 20, resetsAt: "2026-10-21T00:00:00Z" },
      ],
    },
    {
      ...base,
      balances: [
        { amount: 15, currency: "CNY" },
        { amount: 10, currency: "USD" },
      ],
    },
    { ...base, state: "stale" },
    { ...base, state: "unconfigured" },
  ] as ProviderQuota[];
  assert.deepEqual(values.filter(needsAttention), [values[0], values[2]]);
  assert.deepEqual(quotaSummary(values, now), {
    ready: 2,
    soon: 2,
    attention: 2,
  });
});

test("remaining quota inverts only known usage and clamps exhausted or invalid data", () => {
  assert.equal(remainingPercent(87.5), 12.5);
  assert.equal(remainingPercent(0), 100);
  assert.equal(remainingPercent(100), 0);
  assert.equal(remainingPercent(120), 0);
  assert.equal(remainingPercent(-10), 100);
  assert.equal(remainingPercent(null), null);
  assert.equal(remainingPercent(NaN), null);
  assert.equal(remainingPercent(Infinity), null);
});
