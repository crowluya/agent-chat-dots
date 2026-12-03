import { t as translate } from "./i18n.ts";
import { usageTotal, type DailyUsage } from "./usage-date-range.ts";
export type HourlyUsage = Omit<DailyUsage, "task_count"> & { hour: number };
export type HourlyReport = {
  date: string;
  timezone: string;
  hours: HourlyUsage[];
  end?: string;
};
export class HourlyUnsupportedError extends Error {}
export type HourlyAvailability =
  { supported: true; report: HourlyReport } | { supported: false };
export async function readHourlyAvailability(
  read: (path: string) => Promise<unknown>,
  date: string,
  timezone: string,
  runtime?: string,
  end?: string,
): Promise<HourlyAvailability> {
  try {
    return {
      supported: true,
      report: await readHourlyUsage(read, date, timezone, runtime, end),
    };
  } catch (error) {
    if (error instanceof HourlyUnsupportedError) return { supported: false };
    throw error;
  }
}
export function hourlyEndpoint(
  date: string,
  timezone: string,
  runtime?: string,
  end?: string,
) {
  const params = new URLSearchParams({ date, tz: timezone });
  if (end) params.set("end", end);
  if (runtime) params.set("runtime_id", runtime);
  return "/api/dashboard/usage/hourly?" + params;
}
export async function readHourlyUsage(
  read: (path: string) => Promise<unknown>,
  date: string,
  timezone: string,
  runtime?: string,
  end?: string,
): Promise<HourlyReport> {
  let value: unknown;
  try {
    value = await read(hourlyEndpoint(date, timezone, runtime, end));
  } catch (error) {
    // The v0.7.0 runtime visibility gate also returns 404. Probe the same
    // workspace route without a runtime before treating that as no capability.
    if ((error as { status?: number }).status === 404 && runtime) {
      try {
        // Probe the old single-day route to distinguish runtime access from
        // missing native support, even during a rolling backend upgrade.
        await readHourlyUsage(read, date, timezone);
      } catch (probe) {
        if (probe instanceof HourlyUnsupportedError) throw probe;
        throw error;
      }
      throw error;
    }
    if ([404, 405, 501].includes((error as { status?: number }).status || 0))
      throw new HourlyUnsupportedError(
        translate("当前 Multica 后端尚未支持单日小时用量，请升级后重试。"),
      );
    throw error;
  }
  const data = value as Partial<HourlyReport> | null;
  if (
    !data ||
    data.date !== date ||
    data.timezone !== timezone ||
    !Array.isArray(data.hours) ||
    data.hours.length > 24
  )
    throw Error(translate("小时用量响应格式无效，请重试。"));
  const seen = new Set<number>();
  const hours = data.hours.map((row) => {
    if (
      !row ||
      !Number.isInteger(row.hour) ||
      row.hour < 0 ||
      row.hour > 23 ||
      seen.has(row.hour)
    )
      throw Error(translate("小时用量响应格式无效，请重试。"));
    seen.add(row.hour);
    const fields = [
      "input_tokens",
      "output_tokens",
      "cache_read_tokens",
      "cache_write_tokens",
    ] as const;
    if (
      fields.some(
        (field) => !Number.isSafeInteger(row[field]) || row[field] < 0,
      )
    )
      throw Error(translate("小时用量响应格式无效，请重试。"));
    return {
      hour: row.hour,
      date,
      input_tokens: row.input_tokens,
      output_tokens: row.output_tokens,
      cache_read_tokens: row.cache_read_tokens,
      cache_write_tokens: row.cache_write_tokens,
    };
  });
  if (end && data.end === undefined) throw new HourlyUnsupportedError();
  if (data.end !== end)
    throw Error(translate("小时用量响应格式无效，请重试。"));
  return { date, timezone, hours, ...(end ? { end } : {}) };
}
export function hourlyRecords(report: HourlyReport) {
  const byHour = new Map(report.hours.map((row) => [row.hour, row]));
  return Array.from({ length: 24 }, (_, hour) => {
    const row = byHour.get(hour);
    return [
      report.end
        ? `${report.date}/${report.end} ${String(hour).padStart(2, "0")}:00`
        : `${report.date}T${String(hour).padStart(2, "0")}:00`,
      row?.input_tokens || 0,
      row?.output_tokens || 0,
      row?.cache_read_tokens || 0,
      row?.cache_write_tokens || 0,
      row ? usageTotal(row) : 0,
    ] as [string, number, number, number, number, number];
  });
}
export const hourlyPoints = (report: HourlyReport): [string, number][] =>
  hourlyRecords(report).map((row) => [row[0], row[5]]);
