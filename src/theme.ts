export type ThemeName = "wechat" | "qq" | "whatsapp";
export type ColorMode = "system" | "light" | "dark";
export const themeNames: ThemeName[] = ["wechat", "qq", "whatsapp"];
const themeKey = (userId?: string) => `acs-theme:${userId ?? "last"}`;
const colorModeKey = (userId?: string) => `acs-color-mode:${userId ?? "last"}`;

function normalizeTheme(value: string | null): ThemeName {
  return value === "qq" || value === "whatsapp" ? value : "wechat";
}
function normalizeColorMode(value: string | null): ColorMode {
  return value === "light" || value === "dark" ? value : "system";
}
function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* Private mode still keeps the in-memory choice. */
  }
}
const listeners = new Set<() => void>();
let theme = normalizeTheme(read(themeKey()));
let colorMode = normalizeColorMode(read(colorModeKey()));
let systemDark: MediaQueryList | undefined;

function apply() {
  const effectiveMode =
    colorMode === "system" ? (systemDark?.matches ? "dark" : "light") : colorMode;
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.colorMode = effectiveMode;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", effectiveMode === "dark" ? "#161a1d" : "#edf2f7");
}

export function initializeAppearance() {
  systemDark = window.matchMedia?.("(prefers-color-scheme: dark)");
  const handleChange = () => {
    if (colorMode === "system") apply();
  };
  if (systemDark?.addEventListener) systemDark.addEventListener("change", handleChange);
  else systemDark?.addListener(handleChange);
  apply();
}

export const getTheme = () => theme;
export const getColorMode = () => colorMode;
export const subscribeTheme = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
function notify() {
  apply();
  listeners.forEach((listener) => listener());
}
export function setTheme(next: ThemeName, userId?: string) {
  theme = normalizeTheme(next);
  write(themeKey(), theme);
  if (userId) write(themeKey(userId), theme);
  notify();
}
export function setColorMode(next: ColorMode, userId?: string) {
  colorMode = normalizeColorMode(next);
  write(colorModeKey(), colorMode);
  if (userId) write(colorModeKey(userId), colorMode);
  notify();
}
export function loadUserTheme(userId: string): ThemeName {
  const savedTheme = normalizeTheme(read(themeKey(userId)));
  const savedColorMode = normalizeColorMode(read(colorModeKey(userId)));
  if (savedTheme !== theme || savedColorMode !== colorMode) {
    theme = savedTheme;
    colorMode = savedColorMode;
    write(themeKey(), theme);
    write(colorModeKey(), colorMode);
    notify();
  }
  return theme;
}
