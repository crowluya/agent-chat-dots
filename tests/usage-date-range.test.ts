import test from "node:test";
import assert from "node:assert/strict";
import {
  calendarDate,
  shiftDate,
  usageRange,
  filterUsage,
  usagePoints,
  usageTotal,
  usageChartScale,
  formatMillions,
  type DailyUsage,
} from "../src/usage-date-range.ts";
const today = "2026-10-23";
const row = (date: string, n: number): DailyUsage => ({
  date,
  input_tokens: n,
  output_tokens: n * 2,
  cache_read_tokens: n * 3,
  cache_write_tokens: n * 4,
  task_count: 100,
});
test("presets and custom dates use inclusive local calendar days", () => {
  assert.deepEqual(usageRange("1", today), {
    start: today,
    end: today,
    days: 1,
    fetchDays: 1,
  });
  assert.deepEqual(usageRange("yesterday", today), {
    start: "2026-10-22",
    end: "2026-10-22",
    days: 1,
    fetchDays: 2,
  });
  assert.equal(usageRange("7", today)?.start, "2026-10-17");
  assert.equal(usageRange("month", today)?.days, 23);
  assert.deepEqual(usageRange("last-month", "2024-03-01"), {
    start: "2024-02-01",
    end: "2024-02-29",
    days: 29,
    fetchDays: 30,
  });
  assert.deepEqual(usageRange("custom", today, "2026-09-24", today), {
    start: "2026-09-24",
    end: today,
    days: 30,
    fetchDays: 30,
  });
  for (const [start, end] of [
    ["", today],
    ["2026-02-30", today],
    [today, "2026-10-22"],
    [today, "2026-10-24"],
    ["2025-10-23", today],
    ["invalid", today],
  ])
    assert.equal(usageRange("custom", today, start, end), null);
  assert.equal(usageRange("custom", today, "2025-10-24", today)?.days, 365);
});
test("timezone and DST changes do not shift or duplicate calendar dates", () => {
  const now = new Date("2026-10-23T00:30:00Z");
  assert.equal(calendarDate(now, "America/Los_Angeles"), "2026-10-22");
  assert.equal(calendarDate(now, "Asia/Shanghai"), today);
  assert.equal(shiftDate("2026-03-08", 1), "2026-03-09");
  assert.equal(shiftDate("2026-11-01", 1), "2026-11-02");
  assert.equal(
    usageRange("custom", "2026-03-10", "2026-03-07", "2026-03-10")?.days,
    4,
  );
});
test("exclude the upstream extra day and dates after a past range; fill missing days", () => {
  const range = usageRange("custom", today, "2026-10-18", "2026-10-20")!;
  const rows = [
    row("2026-10-17", 999),
    row("2026-10-18", 10),
    row("2026-10-18", 20),
    row("2026-10-20", 50),
    row(today, 999),
    row("bad", 999),
  ];
  const selected = filterUsage(rows, range);
  assert.equal(
    selected.reduce((s, r) => s + usageTotal(r), 0),
    800,
  );
  assert.deepEqual(usagePoints(rows, range, "day"), [
    ["2026-10-18", 300],
    ["2026-10-19", 0],
    ["2026-10-20", 500],
  ]);
  assert.deepEqual(usagePoints(rows, range, "week"), [
    ["2026-10-12", 300],
    ["2026-10-19", 500],
  ]);
  assert.equal(usagePoints([], range, "day").length, 3);
});
test("usage ticks are distinct integers in their unit and cover the maximum", () => {
  for (const maximum of [
    0, 1, 1250, 999999, 1_000_000, 9_000_000, 16_700_000, 372_000_000,
    1_200_000_000, 4_201_429_022,
  ]) {
    const { top, ticks, unitSize } = usageChartScale([0, maximum]);
    assert.ok(top >= maximum && Number.isFinite(top) && top > 0);
    assert.equal(ticks.length, 5);
    assert.equal(ticks[4], 0);
    assert.equal(new Set(ticks).size, 5);
    assert.ok(ticks.every((n) => n >= 0 && n % unitSize === 0));
  }
  assert.deepEqual(
    usageChartScale([372_000_000]).ticks,
    [400_000_000, 300_000_000, 200_000_000, 100_000_000, 0],
  );
  assert.equal(formatMillions(1_200_000_000, "en"), "1,200.00M");
  assert.equal(formatMillions(1250, "en"), "0.00M");
});

test("queries respect native date-window contracts and never request misleading historical rankings", async () => {
  const { usageEndpoints, dailyUsageRecords } =
    await import("../src/usage-date-range.ts");
  const past = usageRange("yesterday", today)!;
  assert.deepEqual(usageEndpoints(past, today, "Asia/Shanghai"), {
    daily: "/api/dashboard/usage/daily?days=2&tz=Asia%2FShanghai",
    ranking: "",
  });
  assert.match(
    usageEndpoints(usageRange("7", today), today, "Asia/Shanghai").ranking,
    /days=7&/,
  );
  assert.match(
    usageEndpoints(usageRange("7", today), today, "Asia/Shanghai", "rt")
      .ranking,
    /days=6&/,
  );
  assert.equal(
    usageEndpoints(usageRange("1", today), today, "UTC", "rt").ranking,
    "",
  );
  assert.deepEqual(usageEndpoints(null, today, "UTC"), {
    daily: "",
    ranking: "",
  });
  assert.deepEqual(
    dailyUsageRecords(
      [row("2026-10-21", 999), row("2026-10-22", 10), row(today, 999)],
      past,
    ),
    [["2026-10-22", 10, 20, 30, 40, 100]],
  );
});
