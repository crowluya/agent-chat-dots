import { t } from "./i18n";
import type { OrcaGoal, OrcaGoalChange } from "./orca-chat-model";

const statuses = {
  active: "进行中",
  paused: "已暂停",
  blocked: "等待继续",
  usageLimited: "达到用量限制",
  budgetLimited: "达到目标预算",
  complete: "已完成",
} as const;

export function OrcaGoalBanner({
  goal,
  busy,
  onChange,
  onEdit,
}: {
  goal: OrcaGoal;
  busy: boolean;
  onChange: (change: OrcaGoalChange) => void;
  onEdit: () => void;
}) {
  const pause = goal.status === "active";
  const resume = ["paused", "blocked", "usageLimited"].includes(goal.status);
  return (
    <section className="orca-goal-banner" aria-label={t("会话目标")}>
      <details>
        <summary>
          <strong>{t("会话目标")}</strong>
          <span role="status">{t(statuses[goal.status])}</span>
          <span className="orca-goal-preview" title={goal.objective}>
            {goal.objective}
          </span>
        </summary>
        <p>{goal.objective}</p>
      </details>
      <div className="orca-goal-actions">
        {(pause || resume) && (
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() =>
              onChange({ kind: "status", status: pause ? "paused" : "active" })
            }
          >
            {t(pause ? "暂停目标" : "恢复目标")}
          </button>
        )}
        <button
          type="button"
          className="text-button"
          onClick={onEdit}
          disabled={busy}
        >
          {t("编辑目标")}
        </button>
        <button
          type="button"
          className="text-button"
          disabled={busy}
          onClick={() => onChange({ kind: "clear" })}
        >
          {t("清除目标")}
        </button>
      </div>
    </section>
  );
}
