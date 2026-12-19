import { messagePreview } from "./chat-model";
import { t } from "./i18n";
import { Icon } from "./ui";
import type { OrcaBot } from "./orca-chat-model";
import { OrcaAvatar } from "./orca-identity";

export function BotQuoteCard({
  bot,
  workspace,
  speaker,
  text,
  files,
  onClear,
  onSettings,
  audience,
}: {
  bot?: OrcaBot;
  workspace: string;
  speaker: string;
  text: string;
  files?: string[];
  onClear: () => void;
  onSettings: (id: string, quick: boolean) => void;
  audience?: {
    members: OrcaBot[];
    recipient?: string;
    change: (id: string) => void;
  };
}) {
  const name = bot?.name || speaker;
  const model = bot?.defaults?.model || t("使用 Orca 默认值");
  const effort = bot?.defaults?.effort;
  return (
    <div className="bot-quote-card">
      <div className="bot-quote-source">
        <OrcaAvatar name={name} bot={bot} workspace={workspace} />
        <div className="bot-quote-copy">
          <strong>
            {t("引用 ·")} {name}
          </strong>
          <div>{messagePreview(text) || t("附件消息")}</div>
          {!!files?.length && <small>{files.join("、")}</small>}
        </div>
        {bot?.settingsKey && (
          <button
            type="button"
            className="icon-button"
            aria-label={t("设置 {0}", [name])}
            title={t("设置 {0}", [name])}
            aria-haspopup="dialog"
            onClick={() => onSettings(bot.id, false)}
          >
            <Icon name="settings" size={18} />
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          aria-label={t("取消引用")}
          title={t("取消引用")}
          onClick={onClear}
        >
          <Icon name="x" size={18} />
        </button>
      </div>
      {(bot?.settingsKey || audience) && (
        <div className="bot-quote-options">
          {bot?.settingsKey && (
            <button
              type="button"
              className="bot-quote-model"
              aria-label={t("切换模型 · {0}", [name])}
              title={[bot.agent, model, effort].filter(Boolean).join(" · ")}
              aria-haspopup="dialog"
              onClick={() => onSettings(bot.id, true)}
            >
              <Icon name="bot" size={16} />
              <span>
                {bot.agent && (
                  <span className="quote-agent">{bot.agent} · </span>
                )}
                {model}
              </span>
              {effort && <span className="quote-effort">· {effort}</span>}
              <Icon name="down" size={14} />
            </button>
          )}
          {audience && (
            <select
              aria-label={t("群消息接收者")}
              value={audience.recipient || ""}
              onChange={(event) => audience.change(event.target.value)}
            >
              <option value="">{t("跟随群设置")}</option>
              {audience.recipient &&
                !audience.members.some((m) => m.id === audience.recipient) && (
                  <option disabled value={audience.recipient}>
                    {t("请重新选择成员")}
                  </option>
                )}
              {audience.members.map((m) => (
                <option key={m.id} value={m.id}>
                  @{m.name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
    </div>
  );
}
