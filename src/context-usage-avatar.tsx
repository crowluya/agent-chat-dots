import { getLocale } from "./i18n.ts";
import { t as translate } from "./i18n.ts";
import { useState, useRef, useEffect, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { AgentAvatar } from "./agent-avatar";
import type { AppContext } from "./live";
import { useNative } from "./use-native";
import {
  contextPresentation,
  type ContextUsage,
  type AgentUsageRow,
} from "./context-usage-model";

export function ContextUsageAvatar({
  ctx,
  agentID,
  task,
  eager = false,
  size = "",
}: {
  ctx: AppContext;
  agentID?: string;
  task?: string;
  eager?: boolean;
  size?: string;
}) {
  const [open, setOpen] = useState(false),
    [rect, setRect] = useState({ left: 0, top: 0 });
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const leave = () => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), 150);
  };
  const context = useNative<{ context: ContextUsage | null }>(
    task && (open || eager) ? `/app/tasks/${task}/context` : null,
    ctx,
    { context: null },
  );
  const usage = useNative<AgentUsageRow[]>(
    open ? "/api/dashboard/usage/by-agent?days=30&tz=UTC" : null,
    ctx,
    [],
  );
  const value = context.error ? null : context.data.context;
  const view = contextPresentation(value);
  const rows = usage.data.filter((r) => r.agent_id === agentID);
  const sum = (field: keyof AgentUsageRow) =>
    rows.length ? rows.reduce((a, r) => a + Number(r[field] || 0), 0) : null;
  const fmt = (n: number | null | undefined) =>
    n == null ? translate("未上报") : n.toLocaleString(getLocale());
  const name =
    ctx.agents.find((a) => a.id === agentID)?.name || translate("智能体");
  const show = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setRect({
      left: Math.min(r.left, Math.max(8, window.innerWidth - 372)),
      top: Math.min(r.bottom + 8, Math.max(8, window.innerHeight - 460)),
    });
    clearTimeout(closeTimer.current);
    setOpen(true);
  };
  return (
    <span className={`context-usage-avatar ${size}`} onMouseLeave={leave}>
      <button
        type="button"
        className="context-avatar-trigger"
        onMouseEnter={(e) => show(e.currentTarget)}
        onFocus={(e) => show(e.currentTarget)}
        onBlur={() => setOpen(false)}
        onClick={(e) => show(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
        }}
        aria-label={translate("{0}上下文用量：{1}", [
          name,
          view.percent === null
            ? translate("未上报")
            : view.percent.toFixed(1) + "%",
        ])}
        aria-expanded={open}
      >
        <AgentAvatar agentID={agentID} size={size} />
        <svg
          className="context-usage-ring"
          viewBox="0 0 48 48"
          aria-hidden="true"
        >
          <circle cx="24" cy="24" r="22" className="context-ring-track" />
          <circle
            cx="24"
            cy="24"
            r="22"
            className="context-ring-value"
            strokeDasharray={`${Math.min(100, view.percent || 0) * 1.3823} 138.23`}
          />
        </svg>
      </button>
      {open &&
        createPortal(
          <aside
            className="context-usage-popover"
            role="tooltip"
            onMouseEnter={() => clearTimeout(closeTimer.current)}
            onMouseLeave={() => setOpen(false)}
            style={
              {
                left: rect.left,
                top: rect.top,
                maxHeight: window.innerHeight - rect.top - 8,
              } as CSSProperties
            }
          >
            <header>
              <strong>{translate("上下文用量")}</strong>
              <span>{name}</span>
            </header>
            {context.error ? (
              <p role="alert">{translate("用量暂时无法读取")}</p>
            ) : context.loading ? (
              <p role="status">{translate("正在读取用量…")}</p>
            ) : (
              <>
                <div className="context-usage-total">
                  <strong>
                    {view.percent === null
                      ? "—"
                      : view.percent.toFixed(1) + "%"}
                  </strong>
                  <span>
                    {translate("已使用")}
                    {fmt(value?.used_tokens)} / {fmt(value?.window_tokens)}
                  </span>
                </div>
                <div
                  className="context-usage-bar"
                  aria-label={translate("已上报的上下文构成")}
                >
                  {view.parts.map((p) => (
                    <i
                      key={p.label}
                      style={{
                        width: `${p.ratio * 100}%`,
                        background: p.color,
                      }}
                    />
                  ))}
                </div>
                <dl>
                  {view.parts.map((p) => (
                    <div key={p.label}>
                      <dt>
                        <i style={{ background: p.color }} />
                        {p.label}
                      </dt>
                      <dd>{fmt(p.tokens)}</dd>
                    </div>
                  ))}
                </dl>
                {!value && (
                  <p>
                    {translate(
                      "此任务尚未上报上下文占用；不以累计 Token 代替。",
                    )}
                  </p>
                )}
                {value && !value.window_tokens && (
                  <p>{translate("服务商未上报上下文窗口上限。")}</p>
                )}
                <small>
                  {translate(
                    "系统提示词、工具及子智能体、对话、MCP、技能的独立拆分尚未上报。",
                  )}
                </small>
                {value && (
                  <small>
                    {translate("观测时间：")}
                    {new Date(value.observed_at).toLocaleString(getLocale())}
                  </small>
                )}
              </>
            )}
            <hr />
            <strong>{translate("近 30 天用量 · UTC")}</strong>
            {usage.error ? (
              <p>{translate("累计用量读取失败")}</p>
            ) : usage.loading ? (
              <p>{translate("正在读取…")}</p>
            ) : (
              <dl>
                {[
                  [translate("输入"), sum("input_tokens")],
                  [translate("输出"), sum("output_tokens")],
                  [translate("缓存读取"), sum("cache_read_tokens")],
                  [translate("缓存写入"), sum("cache_write_tokens")],
                ].map(([label, n]) => (
                  <div key={String(label)}>
                    <dt>{label}</dt>
                    <dd>{fmt(n as number | null)}</dd>
                  </div>
                ))}
              </dl>
            )}
            <small>
              {translate(
                "累计值为工作区内该智能体全部任务用量，与当前上下文占用分别统计。按 Escape 或点击其他位置收起。",
              )}
            </small>
          </aside>,
          document.body,
        )}
    </span>
  );
}
