import { en } from "./locales/en.ts";
import { zhCN } from "./locales/zh-CN.ts";
export type Locale = "zh-CN" | "en";
const storageKey = "acs-language:v1";
export function resolveLocale(
  preferred?: string | null,
  languages: readonly string[] = [],
): Locale {
  if (preferred === "en" || preferred === "zh-CN") return preferred;
  for (const language of languages) {
    if (/^en(?:-|$)/i.test(language)) return "en";
    if (/^zh(?:-|$)/i.test(language)) return "zh-CN";
  }
  return "zh-CN";
}
const listeners = new Set<() => void>();
let locale: Locale = resolveLocale(
  null,
  typeof window === "undefined" ? [] : navigator.languages,
);
try {
  locale = resolveLocale(
    typeof window === "undefined"
      ? null
      : window.localStorage.getItem(storageKey),
    typeof window === "undefined" ? [] : navigator.languages,
  );
} catch {
  /* Storage can be unavailable. */
}
export const getLocale = () => locale;
export const subscribeLocale = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export function setLocale(next: Locale) {
  if (next !== "en" && next !== "zh-CN") return;
  locale = next;
  try {
    if (typeof window !== "undefined")
      window.localStorage.setItem(storageKey, next);
  } catch {
    /* Switching still works in private mode. */
  }
  if (typeof document !== "undefined") document.documentElement.lang = next;
  listeners.forEach((listener) => listener());
}
if (typeof document !== "undefined") document.documentElement.lang = locale;
if (typeof window !== "undefined")
  window.addEventListener("storage", (event) => {
    if (event.key !== storageKey) return;
    const next = resolveLocale(event.newValue, navigator.languages);
    if (next !== locale) {
      locale = next;
      document.documentElement.lang = next;
      listeners.forEach((listener) => listener());
    }
  });
const reverse = new Map<string, string>();
for (const [key, value] of Object.entries(en)) {
  if (typeof value === "string" && !reverse.has(value)) reverse.set(value, key);
}
export function t(source: string, values: readonly unknown[] = []): string {
  const key = Object.hasOwn(en, source)
    ? source
    : reverse.get(source) || source;
  const entry = Object.hasOwn(en, key) ? en[key] : undefined;
  let message =
    locale === "en"
      ? (typeof entry === "object"
          ? Number(values[0]) === 1
            ? entry.one
            : entry.other
          : entry) || source
      : Object.hasOwn(zhCN, key)
        ? zhCN[key as keyof typeof zhCN]
        : key;
  return message.replace(/\{(\d+)\}/g, (match, index) =>
    Number(index) < values.length ? String(values[Number(index)] ?? "") : match,
  );
}
export function localizedRecord<T extends Record<string, string>>(
  record: T,
): T {
  return new Proxy(record, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      return typeof value === "string" ? t(value) : value;
    },
  });
}

export function translateError(message: string) {
  if (
    getLocale() === "en" &&
    /\p{Script=Han}/u.test(message) &&
    !Object.hasOwn(en, message)
  )
    return `${t("服务器返回错误，请重试或查看原始详情。")}\n${t("原始错误详情")}: ${message}`;
  return t(message);
}
