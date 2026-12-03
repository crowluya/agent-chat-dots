import { getLocale } from "./i18n.ts";
import { formatTokenCount, type TokenUnit } from "./token-count-format";

export function TokenCount({
  value,
  unit = "auto",
}: {
  value: number | null;
  unit?: TokenUnit;
}) {
  const exact = formatTokenCount(value, "exact");
  return (
    <span
      className="token-count"
      title={`${exact} Tokens${getLocale() === "zh-CN" || unit === "chinese" ? ` · ${formatTokenCount(value, "chinese")}` : ""}`}
      aria-label={`${exact} Tokens`}
    >
      {formatTokenCount(value, unit)}
    </span>
  );
}
