import { t } from "./i18n.ts";
import { statusText } from "./status-text.ts";
export function StatusFilter({
  items,
  value,
  onChange,
}: {
  items: readonly { status: string }[];
  value: string;
  onChange: (value: string) => void;
}) {
  const states = [
    ...new Set([...items.map((item) => item.status), value].filter(Boolean)),
  ];
  if (states.length < 2 && !value) return null;
  return (
    <select
      className="status-filter"
      aria-label={t("按状态筛选")}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{t("全部状态")}</option>
      {states.map((state) => (
        <option key={state} value={state}>
          {statusText[state] || state}
        </option>
      ))}
    </select>
  );
}
