import { t } from "./i18n";
import { bytes } from "./api";
import type { PreviewProgress } from "./attachment-preview-load";

export function PreviewProgressRing({
  progress,
  preparing = false,
  onCancel,
}: {
  progress?: PreviewProgress;
  preparing?: boolean;
  onCancel?: () => void;
}) {
  const percent =
    !preparing && progress?.total
      ? Math.min(99, Math.floor((progress.loaded / progress.total) * 100))
      : undefined;
  const label = t(preparing ? "正在准备预览…" : "正在加载预览…");
  return (
    <div className="preview-loading">
      <div
        className={`preview-progress-ring ${percent === undefined ? "is-indeterminate" : ""}`}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={percent === undefined ? label : `${percent}%`}
      >
        <svg viewBox="0 0 48 48" aria-hidden="true">
          <circle className="preview-progress-track" cx="24" cy="24" r="20" />
          <circle
            className="preview-progress-value"
            cx="24"
            cy="24"
            r="20"
            pathLength="100"
            strokeDasharray="100"
            strokeDashoffset={percent === undefined ? 72 : 100 - percent}
          />
        </svg>
        {percent !== undefined && <span>{percent}%</span>}
      </div>
      <span role="status">{label}</span>
      {progress && !preparing && (
        <small>
          {bytes(progress.loaded)}
          {progress.total ? ` / ${bytes(progress.total)}` : ""}
        </small>
      )}
      {onCancel && (
        <button type="button" onClick={onCancel}>
          {t("取消加载")}
        </button>
      )}
    </div>
  );
}
