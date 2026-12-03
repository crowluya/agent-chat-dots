import { useSyncExternalStore } from "react";
import {
  getLocale,
  setLocale,
  subscribeLocale,
  t,
  type Locale,
} from "./i18n.ts";
export function LanguageSelect() {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  return (
    <label className="language-select">
      {t("语言")}{" "}
      <select
        aria-label="Language / 语言"
        value={locale}
        onChange={(event) => setLocale(event.target.value as Locale)}
      >
        <option value="zh-CN">简体中文</option>
        <option value="en">English</option>
      </select>
    </label>
  );
}
