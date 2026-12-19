import { useRef, useState } from "react";
import { getLocale, t as translate } from "./i18n.ts";
import { formatTokenCount } from "./token-count-format";
import { formatMillions, usageChartScale } from "./usage-date-range";
export function UsageTrend({
  points,
  start,
  end,
  weekly,
  hourly = false,
  distribution = false,
}: {
  points: [string, number][];
  start: string;
  end: string;
  weekly: boolean;
  hourly?: boolean;
  distribution?: boolean;
}) {
  const [active, setActive] = useState<string | null>(null);
  const scale = usageChartScale(points.map(([, value]) => value));
  const peakButton = useRef<HTMLButtonElement>(null);
  const peak = points.reduce<[string, number] | undefined>(
    (best, p) => (!best || p[1] > best[1] ? p : best),
    undefined,
  );
  const selected = points.find(([date]) => date === active);
  const description = ([date, value]: [string, number]) =>
    translate("{0}：{1} Tokens（精确 {2}）", [
      distribution
        ? `${start}–${end} ${date.slice(-5)}–${String((Number(date.slice(-5, -3)) + 1) % 24).padStart(2, "0")}:00`
        : hourly
          ? `${date.replace("T", " ")}–${String((Number(date.slice(11, 13)) + 1) % 24).padStart(2, "0")}:00`
          : date,
      formatMillions(value, getLocale()),
      formatTokenCount(value, "exact"),
    ]);
  return (
    <section
      className="usage-trend"
      aria-label={translate("{0} 至 {1} Token 用量", [start, end])}
    >
      <div className="usage-chart-caption">
        <span>
          {scale.unit === "M"
            ? translate("单位：M（百万 Tokens）")
            : translate("单位：K（千 Tokens）")}
        </span>
        {peak && (
          <button
            type="button"
            className="usage-peak"
            onClick={() => {
              const bar = peakButton.current;
              bar?.focus({ preventScroll: true });
              bar?.scrollIntoView({ block: "nearest", inline: "center" });
            }}
          >
            {translate("峰值")} · {hourly ? peak[0].slice(-5) : peak[0]} ·{" "}
            {formatTokenCount(peak[1], "exact")}
          </button>
        )}
        <span role="status">
          {selected
            ? description(selected)
            : translate("悬停或聚焦柱形查看精确用量")}
        </span>
      </div>
      <div className="usage-chart-layout">
        <div className="usage-y-axis" aria-hidden="true">
          {scale.ticks.map((value) => (
            <span key={value}>
              {(value / scale.unitSize).toLocaleString(getLocale())}
              {scale.unit}
            </span>
          ))}
        </div>
        <div className="usage-plot-scroll">
          <div
            className="native-token-chart"
            style={{
              minWidth: `${Math.max(240, points.length * (weekly ? 52 : 40))}px`,
            }}
          >
            <div className="usage-grid" aria-hidden="true">
              {scale.ticks.map((value) => (
                <i key={value} />
              ))}
            </div>
            {points.map((point) => (
              <button
                ref={point === peak ? peakButton : undefined}
                key={point[0]}
                type="button"
                className="native-token-bar"
                title={description(point)}
                aria-label={description(point)}
                data-selected={selected === point || undefined}
                onClick={() => setActive(point[0])}
                onMouseEnter={() => setActive(point[0])}
                onMouseLeave={(e) => {
                  if (!e.currentTarget.matches(":focus")) setActive(null);
                }}
                onFocus={() => setActive(point[0])}
                onBlur={() => setActive(null)}
              >
                <span
                  style={{
                    height: `${Math.max(0, point[1] / scale.top) * 100}%`,
                  }}
                />
                <small>
                  {hourly ? point[0].slice(-5) : point[0].slice(5)}
                  {weekly ? translate("周") : ""}
                </small>
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
