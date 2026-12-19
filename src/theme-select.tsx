import { useId, useSyncExternalStore } from "react";
import { t as translate } from "./i18n.ts";
import {
  getColorMode,
  getTheme,
  setColorMode,
  setTheme,
  subscribeTheme,
  type ThemeName,
} from "./theme.ts";
import { Icon } from "./ui";

const options: { id: ThemeName; label: string; hint: string }[] = [
  { id: "wechat", label: "微信", hint: "经典气泡" },
  { id: "qq", label: "QQ", hint: "快捷选图" },
  { id: "whatsapp", label: "WhatsApp", hint: "未读筛选与右滑引用" },
];

const colorModes = [
  { id: "system", label: "跟随系统", icon: "runtime" },
  { id: "light", label: "浅色", icon: "sun" },
  { id: "dark", label: "深色", icon: "moon" },
] as const;

export function ThemeSelect({ userId }: { userId?: string }) {
  const groupId = useId();
  const theme = useSyncExternalStore(subscribeTheme, getTheme, getTheme);
  const colorMode = useSyncExternalStore(
    subscribeTheme,
    getColorMode,
    getColorMode,
  );
  return (
    <>
      <details className="preference-row">
        <summary>
          {translate("显示模式")}
          <span>
            {translate(colorModes.find((mode) => mode.id === colorMode)!.label)}
          </span>
          <Icon name="right" size={16} />
        </summary>
        <fieldset className="theme-select" aria-label={translate("显示模式")}>
          <div className="theme-options">
            {colorModes.map((mode) => (
              <label
                key={mode.id}
                className={`theme-option color-mode-option ${colorMode === mode.id ? "active" : ""}`}
              >
                <input
                  type="radio"
                  name={`color-mode-${groupId}`}
                  value={mode.id}
                  checked={colorMode === mode.id}
                  onChange={() => setColorMode(mode.id, userId)}
                />
                <Icon name={mode.icon} size={16} />
                <strong>{translate(mode.label)}</strong>
              </label>
            ))}
          </div>
        </fieldset>
      </details>
      <details className="preference-row">
        <summary>
          <span id={groupId}>{translate("外观主题")}</span>
          <span>{options.find((option) => option.id === theme)?.label}</span>
          <Icon name="right" size={16} />
        </summary>
        <fieldset className="theme-select">
          <div
            className="theme-options"
            role="radiogroup"
            aria-labelledby={groupId}
          >
            {options.map((option) => (
              <label
                key={option.id}
                className={`theme-option theme-swatch-${option.id} ${theme === option.id ? "active" : ""}`}
              >
                <input
                  type="radio"
                  name={`theme-${groupId}`}
                  value={option.id}
                  checked={theme === option.id}
                  onChange={() => setTheme(option.id, userId)}
                />
                <span className="theme-dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                <strong>{option.label}</strong>
                <small>{translate(option.hint)}</small>
                {theme === option.id && (
                  <Icon name="check" size={15} className="theme-check" />
                )}
              </label>
            ))}
          </div>
        </fieldset>
      </details>
    </>
  );
}
