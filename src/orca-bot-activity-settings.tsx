import { useState } from "react";
import { errorText } from "./api";
import { t } from "./i18n";
import { Button } from "./ui";

const lookCadences = [
  ["every-4h", "每 4 小时，08:00–20:00"],
  ["every-2h", "每 2 小时，08:00–20:00"],
  ["twice-daily", "每天两次，08:00 和 13:00"],
  ["mornings", "每天 08:00"],
] as const;
const tidyCadences = [
  ["night", "每晚凌晨 3 点之后"],
  ["week", "每周一次，凌晨 3 点之后"],
] as const;
const staleChoices = [3, 5, 7, 14, "never"] as const;

type LookAround = {
  on: boolean;
  every: (typeof lookCadences)[number][0];
  weekdaysOnly: boolean;
  focus: string;
};
type TidyUp = { on: boolean; every: (typeof tidyCadences)[number][0] };
type StaleChoice = (typeof staleChoices)[number];

export type OrcaBotActivity = {
  lookAround: LookAround | null;
  tidyUp: TidyUp;
  itemsStale: StaleChoice;
};

export type OrcaBotActivityPatch = {
  lookAround?: Partial<LookAround>;
  tidyUp?: Partial<TidyUp>;
  itemsStale?: StaleChoice;
};

function changedFields<T extends object>(current: T, draft: T) {
  const changes: Partial<T> = {};
  for (const key of Object.keys(draft) as (keyof T)[]) {
    if (current[key] !== draft[key]) changes[key] = draft[key];
  }
  return Object.keys(changes).length ? changes : undefined;
}

export function OrcaBotActivitySettings({
  settings,
  busy,
  onSave,
}: {
  settings: OrcaBotActivity;
  busy: boolean;
  onSave: (changes: OrcaBotActivityPatch) => Promise<void>;
}) {
  const [lookPatch, setLookPatch] = useState<Partial<LookAround>>({});
  const [tidyPatch, setTidyPatch] = useState<Partial<TidyUp>>({});
  const [staleChoice, setStaleChoice] = useState<StaleChoice>();
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const look = settings.lookAround
    ? { ...settings.lookAround, ...lookPatch }
    : null;
  const tidy = { ...settings.tidyUp, ...tidyPatch };
  const stale = staleChoice ?? settings.itemsStale;

  const lookAround =
    settings.lookAround && look
      ? changedFields(settings.lookAround, {
          ...look,
          focus: look.focus.trim(),
        })
      : undefined;
  const tidyUp = changedFields(settings.tidyUp, tidy);
  const changed = !!(lookAround || tidyUp || stale !== settings.itemsStale);

  async function save() {
    if (!changed || busy) return;
    setError("");
    setSaved(false);
    try {
      await onSave({
        lookAround,
        tidyUp,
        itemsStale: stale === settings.itemsStale ? undefined : stale,
      });
      setLookPatch({});
      setTidyPatch({});
      setStaleChoice(undefined);
      setSaved(true);
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  return (
    <form
      className="orca-bot-activity"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset id="orca-bot-schedule" tabIndex={-1} disabled={busy}>
        <legend>{t("计划")}</legend>
        {look && (
          <>
            <label className="orca-active-switch">
              <input
                type="checkbox"
                checked={look.on}
                onChange={(event) =>
                  setLookPatch({ ...lookPatch, on: event.target.checked })
                }
              />
              {t("巡视")}
            </label>
            <label>
              {t("巡视频率")}
              <select
                value={look.every}
                onChange={(event) => {
                  const choice = lookCadences.find(
                    ([value]) => value === event.target.value,
                  );
                  if (choice) setLookPatch({ ...lookPatch, every: choice[0] });
                }}
              >
                {lookCadences.map(([value, label]) => (
                  <option key={value} value={value}>
                    {t(label)}
                  </option>
                ))}
              </select>
            </label>
            <label className="orca-active-switch">
              <input
                type="checkbox"
                checked={look.weekdaysOnly}
                onChange={(event) =>
                  setLookPatch({
                    ...lookPatch,
                    weekdaysOnly: event.target.checked,
                  })
                }
              />
              {t("仅限工作日")}
            </label>
            <label>
              {t("巡视重点")}
              <input
                type="text"
                value={look.focus}
                maxLength={500}
                onChange={(event) =>
                  setLookPatch({ ...lookPatch, focus: event.target.value })
                }
              />
            </label>
          </>
        )}
        <label className="orca-active-switch">
          <input
            type="checkbox"
            checked={tidy.on}
            onChange={(event) =>
              setTidyPatch({ ...tidyPatch, on: event.target.checked })
            }
          />
          {t("记忆维护")}
        </label>
        <label>
          {t("记忆维护频率")}
          <select
            value={tidy.every}
            onChange={(event) => {
              const choice = tidyCadences.find(
                ([value]) => value === event.target.value,
              );
              if (choice) setTidyPatch({ ...tidyPatch, every: choice[0] });
            }}
          >
            {tidyCadences.map(([value, label]) => (
              <option key={value} value={value}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>
        <p className="orca-setting-help">
          {t("计划按运行 Orca 的电脑的本地时间执行。")}
        </p>
      </fieldset>
      <fieldset id="orca-bot-items" tabIndex={-1} disabled={busy}>
        <legend>{t("事项")}</legend>
        <label>
          {t("多久后将事项标记为长期无活动")}
          <select
            value={stale}
            onChange={(event) =>
              setStaleChoice(
                staleChoices.find(
                  (choice) => String(choice) === event.target.value,
                ),
              )
            }
          >
            {staleChoices.map((choice) => (
              <option key={choice} value={choice}>
                {choice === "never" ? t("从不") : t("{0} 天", [choice])}
              </option>
            ))}
          </select>
        </label>
        <p className="orca-setting-help">
          {t("计划中的事项按此时长的 3 倍计算。")}
        </p>
        <Button type="submit" primary disabled={!changed || busy}>
          {t("保存计划和事项")}
        </Button>
        {changed && (
          <small className="orca-unsaved" role="status">
            {t("未保存的更改")}
          </small>
        )}
        {saved && !changed && <p role="status">{t("已保存")}</p>}
        {error && <p role="alert">{error}</p>}
      </fieldset>
    </form>
  );
}
