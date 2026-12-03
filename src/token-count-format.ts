import { getLocale } from "./i18n.ts";
import { t as translate } from "./i18n.ts";
export type TokenUnit = "auto" | "chinese" | "exact";

export function formatTokenCount(
  value: number | null,
  unit: TokenUnit = "auto",
) {
  if (value === null || !Number.isFinite(value)) return translate("未上报");
  if (unit === "exact") return value.toLocaleString(getLocale());
  const scales: [number, string][] =
    unit === "chinese"
      ? [
          [1e8, "亿"],
          [1e4, "万"],
        ]
      : [
          [1e9, "B"],
          [1e6, "M"],
          [1e3, "K"],
        ];
  // Select after rounding too, so a near-boundary value reads 1M, not 1,000K.
  for (let i = 0; i < scales.length; i++) {
    const [scale, suffix] = scales[i];
    const promoted =
      i + 1 < scales.length &&
      Math.round((Math.abs(value) / scales[i + 1][0]) * 100) / 100 >=
        scale / scales[i + 1][0];
    if (Math.abs(value) >= scale || promoted)
      return (
        (value / scale).toLocaleString(getLocale(), {
          minimumFractionDigits: suffix === "M" || suffix === "B" ? 2 : 0,
          maximumFractionDigits: 2,
        }) + suffix
      );
  }
  return value.toLocaleString(getLocale());
}
