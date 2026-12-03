import test from "node:test";
import assert from "node:assert/strict";
import {
  readHourlyUsage,
  readHourlyAvailability,
  hourlyEndpoint,
  hourlyPoints,
  hourlyRecords,
} from "../src/usage-hourly.ts";
const date = "2026-10-23",
  timezone = "Asia/Shanghai";
const sample = {
  hour: 14,
  input_tokens: 1_000_000,
  output_tokens: 200_000,
  cache_read_tokens: 3_000_000,
  cache_write_tokens: 50_000,
};
test("range hours use the requested inclusive dates and reject a single-day reply from an older backend", async () => {
  const end = "2026-10-29";
  const singleDay = { date, timezone, hours: [sample] };
  const report = await readHourlyUsage(
    async (request) => {
      assert.equal(
        request,
        "/api/dashboard/usage/hourly?date=2026-10-23&tz=Asia%2FShanghai&end=2026-10-29",
      );
      return { ...singleDay, end };
    },
    date,
    timezone,
    undefined,
    end,
  );
  assert.deepEqual(hourlyPoints(report)[14], [
    `${date}/${end} 14:00`,
    4_250_000,
  ]);
  assert.deepEqual(
    await readHourlyAvailability(
      async () => singleDay,
      date,
      timezone,
      undefined,
      end,
    ),
    { supported: false },
  );
  await assert.rejects(
    readHourlyAvailability(
      async () => ({ ...singleDay, end: date }),
      date,
      timezone,
      undefined,
      end,
    ),
  );
});
test("runtime privacy 404 is not mistaken for a missing hourly capability", async () => {
  const denied = Object.assign(Error("runtime not found"), { status: 404 });
  const paths: string[] = [];
  await assert.rejects(
    readHourlyAvailability(
      async (path) => {
        paths.push(path);
        if (path.includes("runtime_id=")) throw denied;
        return { date, timezone, hours: [] };
      },
      date,
      timezone,
      "private",
    ),
    (error) => error === denied,
  );
  assert.equal(paths.length, 2);
  assert.deepEqual(
    await readHourlyAvailability(
      async () => {
        throw denied;
      },
      date,
      timezone,
      "private",
    ),
    { supported: false },
  );
});
test("stock backend capability absence permits daily fallback; authorization, server errors and malformed data remain errors", async () => {
  for (const status of [404, 405, 501]) {
    assert.deepEqual(
      await readHourlyAvailability(
        async () => {
          throw Object.assign(Error("unavailable"), { status });
        },
        date,
        timezone,
      ),
      { supported: false },
    );
  }
  const report = { date, timezone, hours: [] };
  assert.deepEqual(
    await readHourlyAvailability(async () => report, date, timezone),
    {
      supported: true,
      report,
    },
  );
  for (const status of [400, 401, 403, 429, 500, 502]) {
    const error = Object.assign(Error("failed"), { status });
    await assert.rejects(
      readHourlyAvailability(
        async () => {
          throw error;
        },
        date,
        timezone,
      ),
      (e) => e === error,
    );
  }
  await assert.rejects(
    readHourlyAvailability(async () => ({}), date, timezone),
  );
});
test("single-day hourly source requests date/timezone/runtime and preserves all exact categories", async () => {
  const paths: string[] = [];
  const report = await readHourlyUsage(
    async (p) => {
      paths.push(p);
      return { date, timezone, hours: [sample] };
    },
    date,
    timezone,
    "rt",
  );
  assert.equal(
    paths[0],
    "/api/dashboard/usage/hourly?date=2026-10-23&tz=Asia%2FShanghai&runtime_id=rt",
  );
  assert.ok(!hourlyEndpoint(date, timezone).includes("runtime_id"));
  const points = hourlyPoints(report),
    records = hourlyRecords(report);
  assert.equal(points.length, 24);
  assert.equal(records.length, 24);
  assert.deepEqual(points[14], [date + "T14:00", 4_250_000]);
  assert.deepEqual(records[14], [
    date + "T14:00",
    1_000_000,
    200_000,
    3_000_000,
    50_000,
    4_250_000,
  ]);
  assert.deepEqual(points[0], [date + "T00:00", 0]);
  assert.equal(points[23][0], date + "T23:00");
  assert.equal(
    points.reduce((sum, [, n]) => sum + n, 0),
    4_250_000,
  );
});
test("malformed hourly values or a different date/timezone cannot become a zero-use chart", async () => {
  for (const value of [
    null,
    [],
    { date, timezone, hours: null },
    { date: "2026-10-22", timezone, hours: [] },
    { date, timezone: "UTC", hours: [] },
    ...[
      { ...sample, hour: 24 },
      { ...sample, hour: -1 },
      { ...sample, hour: 1.5 },
      { ...sample, input_tokens: -1 },
      { ...sample, input_tokens: "1" },
      { ...sample, input_tokens: NaN },
      { ...sample, output_tokens: undefined },
    ].map((row) => ({ date, timezone, hours: [row] })),
    { date, timezone, hours: [sample, sample] },
  ])
    await assert.rejects(
      readHourlyUsage(async () => value, date, timezone),
      /响应格式无效|response is invalid/,
    );
  const empty = await readHourlyUsage(
    async () => ({ date, timezone, hours: [] }),
    date,
    timezone,
  );
  assert.equal(
    hourlyPoints(empty).every(([, n]) => n === 0),
    true,
  );
});
test("unsupported backend is explicit and never falls back to mixed-day legacy hour totals", async () => {
  for (const status of [404, 405, 501]) {
    let calls = 0;
    await assert.rejects(
      readHourlyUsage(
        async () => {
          calls++;
          throw Object.assign(Error("missing"), { status });
        },
        date,
        timezone,
      ),
      /尚未支持|does not support/,
    );
    assert.equal(calls, 1);
  }
  for (const status of [401, 403, 500]) {
    const error = Object.assign(Error("denied"), { status });
    await assert.rejects(
      readHourlyUsage(
        async () => {
          throw error;
        },
        date,
        timezone,
      ),
      (e) => e === error,
    );
  }
});
