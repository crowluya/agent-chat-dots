/** Calendar arithmetic uses UTC date labels; local dates are resolved before arithmetic. */
const DAY = 86_400_000;
export const usageFields = [
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
  "task_count",
] as const;
export type DailyUsage = { date?: string; agent_id?: string } & Record<
  (typeof usageFields)[number],
  number
>;
export type UsageRange = {
  start: string;
  end: string;
  days: number;
  fetchDays: number;
};
export function calendarDate(
  now = new Date(),
  timezone = Intl.DateTimeFormat().resolvedOptions().timeZone,
) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (name: string) => parts.find((p) => p.type === name)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
export function validDate(value: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
export function shiftDate(value: string, days: number) {
  return new Date(Date.parse(value + "T00:00:00Z") + days * DAY)
    .toISOString()
    .slice(0, 10);
}
export function usageRange(
  preset: string,
  today: string,
  customStart = "",
  customEnd = "",
): UsageRange | null {
  let start = today,
    end = today;
  if (preset === "custom") {
    start = customStart;
    end = customEnd;
  } else if (preset === "yesterday") start = end = shiftDate(today, -1);
  else if (preset === "month") start = today.slice(0, 7) + "-01";
  else if (preset === "last-month") {
    end = shiftDate(today.slice(0, 7) + "-01", -1);
    start = end.slice(0, 7) + "-01";
  } else if (/^(1|7|14|30|90)$/.test(preset))
    start = shiftDate(today, -(Number(preset) - 1));
  else return null;
  if (
    !validDate(start) ||
    !validDate(end) ||
    start > end ||
    end > today ||
    start < shiftDate(today, -364)
  )
    return null;
  return {
    start,
    end,
    days: Math.round((Date.parse(end) - Date.parse(start)) / DAY) + 1,
    fetchDays: Math.round((Date.parse(today) - Date.parse(start)) / DAY) + 1,
  };
}
export function filterUsage(rows: DailyUsage[], range: UsageRange) {
  return rows.filter((row) => {
    const date = row.date?.slice(0, 10) || "";
    return validDate(date) && date >= range.start && date <= range.end;
  });
}
export const usageTotal = (
  row: Pick<
    DailyUsage,
    | "input_tokens"
    | "output_tokens"
    | "cache_read_tokens"
    | "cache_write_tokens"
  >,
) =>
  (
    [
      "input_tokens",
      "output_tokens",
      "cache_read_tokens",
      "cache_write_tokens",
    ] as const
  ).reduce(
    (sum, field) => sum + (Number.isFinite(row[field]) ? row[field] : 0),
    0,
  );
export function usagePoints(
  rows: DailyUsage[],
  range: UsageRange,
  period: string,
): [string, number][] {
  const grouped = new Map<string, number>();
  const bucket = (date: string) =>
    period === "week"
      ? shiftDate(date, -((new Date(date + "T00:00:00Z").getUTCDay() + 6) % 7))
      : date;
  for (let date = range.start; date <= range.end; date = shiftDate(date, 1))
    grouped.set(bucket(date), 0);
  for (const row of filterUsage(rows, range)) {
    const key = bucket(row.date!.slice(0, 10));
    grouped.set(key, (grouped.get(key) || 0) + usageTotal(row));
  }
  return [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b));
}
export function usageChartScale(values: number[]) {
  const max = Math.max(0, ...values.filter(Number.isFinite));
  const rough = Math.max((max || 1_000_000) / 4, 10_000);
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const niceStep = [1, 2, 2.5, 5, 10]
    .map((n) => n * magnitude)
    .find((n) => n >= rough)!;
  const unit = niceStep >= 1_000_000 ? "M" : "K";
  const unitSize = unit === "M" ? 1_000_000 : 1_000;
  const step = Math.ceil(niceStep / unitSize) * unitSize;
  const top = step * 4;
  return { top, ticks: [top, step * 3, step * 2, step, 0], unit, unitSize };
}
export const formatMillions = (value: number, locale: string) =>
  `${(value / 1_000_000).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}M`;

export function usageEndpoints(
  range: UsageRange | null,
  today: string,
  timezone: string,
  runtime?: string,
) {
  if (!range) return { daily: "", ranking: "" };
  const tz = encodeURIComponent(timezone);
  return {
    daily: runtime
      ? `/api/runtimes/${runtime}/usage?days=${range.fetchDays}&tz=${tz}`
      : `/api/dashboard/usage/daily?days=${range.fetchDays}&tz=${tz}`,
    // Native runtime rollups cover N+1 days, workspace rollups exactly N.
    ranking:
      range.end !== today || (runtime && range.days === 1)
        ? ""
        : runtime
          ? `/api/runtimes/${runtime}/usage/by-agent?days=${range.days - 1}&tz=${tz}`
          : `/api/dashboard/usage/by-agent?days=${range.days}&tz=${tz}`,
  };
}
export function dailyUsageRecords(rows: DailyUsage[], range: UsageRange) {
  return usagePoints(rows, range, "day").map(([date, total]) => {
    const records = filterUsage(rows, range).filter(
      (row) => row.date?.slice(0, 10) === date,
    );
    return [
      date,
      ...usageFields
        .slice(0, 4)
        .map((field) =>
          records.reduce(
            (sum, row) => sum + (Number.isFinite(row[field]) ? row[field] : 0),
            0,
          ),
        ),
      total,
    ];
  });
}
