import { localizedRecord } from "./i18n.ts";
import { getLocale } from "./i18n.ts";
import { t as translate } from "./i18n.ts";
import { QueryHistory, useQueryHistory } from "./query-history";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AppContext } from "./live";
import { api, errorText } from "./api";
import { Badge, Button, Empty, Icon } from "./ui";
import { CodexResetCardsView } from "./quota-reset-cards";
import { RuntimeProviderIcon } from "./runtime-provider-icon";
import {
  quotaDate,
  quotaSummary,
  needsAttention,
  remainingPercent,
  resetCountdown,
  type ProviderQuota,
  type QuotaResponse,
} from "./quota-model";

const states: Record<ProviderQuota["state"], string> = localizedRecord({
  ok: "已同步",
  stale: "数据已过期",
  unconfigured: "未关联账户",
  unauthorized: "需要授权",
  rateLimited: "查询限流",
  unsupported: "无窗口数据",
  error: "同步失败",
});
const fmt = (n: number) =>
  n.toLocaleString(getLocale(), { maximumFractionDigits: 2 });
export function ProviderCard({
  item,
  now,
}: {
  item: ProviderQuota;
  now: number;
}) {
  const warning = item.state !== "ok" && item.state !== "unconfigured";
  return (
    <article
      className={`quota-provider quota-${item.provider}`}
      aria-labelledby={`quota-title-${item.provider}`}
    >
      <header className="quota-provider-header">
        {item.provider === "antigravity" ? (
          <RuntimeProviderIcon provider={item.provider} />
        ) : (
          <div className="quota-provider-mark" aria-hidden="true">
            {item.provider === "glm"
              ? "G"
              : item.provider === "deepseek"
                ? "D"
                : item.provider === "devin"
                  ? "V"
                  : "C"}
          </div>
        )}
        <div className="quota-provider-name">
          <h2 id={`quota-title-${item.provider}`}>{item.name}</h2>
          <p>
            {item.provider === "deepseek"
              ? translate("API 账户余额")
              : translate("订阅套餐额度")}
            {item.plan ? ` · ${item.plan}` : ""}
          </p>
        </div>
        <Badge
          tone={warning ? "orange" : item.state === "ok" ? "green" : "gray"}
        >
          {states[item.state]}
        </Badge>
      </header>
      {item.message && (
        <p
          className={`quota-message ${warning ? "warning" : ""}`}
          role={warning ? "status" : undefined}
        >
          {item.message}
          {item.isStale && translate(" 以下保留上次成功同步的数据。")}
        </p>
      )}
      {item.available === false && (
        <p className="quota-message warning">
          {translate(
            "服务商报告此 API 账户当前不可用，请到官网检查余额或账户状态。",
          )}
        </p>
      )}
      {!!item.windows.length && (
        <div className="quota-windows">
          {item.windows.map((window) => {
            const remaining = remainingPercent(window.usedPercent);
            const count =
              item.provider === "antigravity" ? window.remainingAmount : null;
            return (
              <section
                className="quota-window"
                key={window.id}
                aria-label={window.label}
              >
                <h3>{window.label}</h3>
                <div className="quota-percent">
                  {remaining === null ? (
                    count === null ? (
                      <strong>{translate("剩余额度未知")}</strong>
                    ) : (
                      <>
                        <strong>{fmt(count)}</strong>
                        <span>{translate("剩余")}</span>
                      </>
                    )
                  ) : (
                    <>
                      <strong>
                        {fmt(remaining)}
                        <small>%</small>
                      </strong>
                      <span>{translate("剩余")}</span>
                    </>
                  )}
                </div>
                {remaining !== null && (
                  <progress
                    className={remaining <= 20 ? "quota-high" : ""}
                    max={100}
                    value={remaining}
                    aria-label={translate("{0}剩余 {1}%", [
                      window.label,
                      fmt(remaining),
                    ])}
                  />
                )}
                {remaining !== null && count !== null && (
                  <p className="quota-counts">
                    {translate("剩余 {0}", [fmt(count)])}
                  </p>
                )}
                {window.limitAmount !== null && (
                  <p className="quota-counts">
                    {window.remainingAmount !== null
                      ? translate("剩余 {0} / ", [fmt(window.remainingAmount)])
                      : window.usedAmount !== null
                        ? translate("已用 {0} / ", [fmt(window.usedAmount)])
                        : translate("上限 ")}
                    {fmt(window.limitAmount)}{" "}
                    {window.unit === "calls"
                      ? translate("次")
                      : window.unit === "credits"
                        ? "credits"
                        : translate("额度单位")}
                    {window.remainingAmount !== null &&
                    window.usedAmount !== null
                      ? translate(" · 已用 {0}", [fmt(window.usedAmount)])
                      : ""}
                  </p>
                )}
                <p className="quota-reset">
                  <Icon name="clock" size={14} />
                  {resetCountdown(window.resetsAt, now)}
                </p>
                {window.resetsAt && (
                  <time className="quota-absolute" dateTime={window.resetsAt}>
                    {quotaDate(window.resetsAt)}
                  </time>
                )}
              </section>
            );
          })}
        </div>
      )}
      {!!item.balances.length && (
        <div className="quota-balances">
          {item.balances.map((balance, i) => (
            <section key={`${balance.currency}-${i}`}>
              <h3>
                {item.provider === "devin"
                  ? translate("额外用量余额 ·")
                  : translate("可用余额 ·")}
                {balance.currency}
              </h3>
              <strong className="quota-money">
                {new Intl.NumberFormat(getLocale(), {
                  style: "currency",
                  currency: balance.currency,
                }).format(balance.amount)}
              </strong>
              <dl className="quota-balance-breakdown">
                {balance.paid !== null && (
                  <div>
                    <dt>{translate("充值余额")}</dt>
                    <dd>
                      {fmt(balance.paid)} {balance.currency}
                    </dd>
                  </div>
                )}
                {balance.granted !== null && (
                  <div>
                    <dt>{translate("赠送余额")}</dt>
                    <dd>
                      {fmt(balance.granted)} {balance.currency}
                    </dd>
                  </div>
                )}
              </dl>
              <p className="quota-reset">
                {translate("余额按实际扣费；接口不提供重置周期或重置日期。")}
              </p>
            </section>
          ))}
        </div>
      )}
      {item.provider === "devin" && (
        <p className="quota-explainer">
          {translate(
            "此处为 Devin 账户共享额度，与本地 Token 统计分别计算；模型单独限流请以 Devin 提示为准。",
          )}
        </p>
      )}
      {item.credits && (
        <p className="quota-credit">
          {translate("额外 credits：")}
          {item.credits.unlimited
            ? translate("不限额")
            : item.credits.amount !== null
              ? fmt(item.credits.amount)
              : translate("未返回数量")}
          {translate("（不是货币余额）")}
        </p>
      )}
      {item.resetCards && (
        <CodexResetCardsView data={item.resetCards} now={now} />
      )}
      <footer className="quota-provider-footer">
        <div className="quota-sync-info">
          {item.fetchedAt && (
            <span>
              {translate("最近同步")}{" "}
              <time dateTime={item.fetchedAt}>{quotaDate(item.fetchedAt)}</time>
            </span>
          )}
          <span>{item.source}</span>
        </div>
        <a
          className="button quota-dashboard"
          href={item.dashboardUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          {item.provider === "antigravity"
            ? translate("查询说明")
            : translate("查看官网")}
          <Icon name="external" size={15} />
        </a>
      </footer>
    </article>
  );
}

export function QuotaPage({ ctx }: { ctx: AppContext }) {
  const history = useQueryHistory(
    ctx.user.id,
    ctx.workspace.id,
    ctx.management.client.context,
  );
  const scope = `${ctx.user.id}:${ctx.workspace.id}`;
  const [result, setResult] = useState<{
    scope: string;
    data: QuotaResponse;
  } | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [now, setNow] = useState(Date.now);
  const sequence = useRef(0),
    controller = useRef<AbortController | null>(null);
  const load = useCallback(
    async (refresh = false) => {
      controller.current?.abort();
      const current = new AbortController();
      controller.current = current;
      const ticket = ++sequence.current;
      setBusy(true);
      setError("");
      try {
        const data = await api<QuotaResponse>(
          refresh ? "/app/quota/refresh" : "/app/quota",
          ctx.workspace.id,
          {
            method: refresh ? "POST" : "GET",
            signal: current.signal,
          },
        );
        if (ticket === sequence.current && !current.signal.aborted) {
          setResult({ scope, data });
          const numbers: Record<string, number | null> = {};
          const providers = data.providers.map((p) => ({
            provider: p.provider,
            state: p.state,
            isStale: p.isStale,
            fetchedAt: p.fetchedAt,
            attemptedAt: p.attemptedAt,
            windows: p.windows,
            balances: p.balances,
            resetCards: p.resetCards,
          }));
          for (const p of data.providers) {
            for (const w of p.windows) {
              numbers[`${p.provider}.${w.id}.已用%`] = w.usedPercent;
              numbers[`${p.provider}.${w.id}.已用`] = w.usedAmount;
              numbers[`${p.provider}.${w.id}.上限`] = w.limitAmount;
              if (p.provider === "antigravity" && w.remainingAmount !== null)
                numbers[`${p.provider}.${w.id}.剩余`] = w.remainingAmount;
            }
            for (const b of p.balances)
              numbers[`${p.provider}.余额.${b.currency}`] = b.amount;
            numbers[`${p.provider}.可用重置卡`] =
              p.resetCards?.availableCount ?? null;
          }
          history.save({
            kind: "quota",
            params: { scope: "服务商额度快照" },
            numbers,
            detail: { providers },
          });
        }
      } catch (e) {
        if (!current.signal.aborted && ticket === sequence.current)
          setError(errorText(e));
      } finally {
        if (!current.signal.aborted && ticket === sequence.current)
          setBusy(false);
      }
    },
    [scope, ctx.workspace.id, history.save],
  );
  useEffect(() => {
    setResult(null);
    void load();
    return () => {
      controller.current?.abort();
      sequence.current++;
    };
  }, [load]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    const visible = () => {
      if (document.visibilityState === "visible") {
        setNow(Date.now());
        void load();
      }
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [load]);
  const data = result?.scope === scope ? result.data : null;
  useEffect(() => {
    if (!data || busy) return;
    const next = data.providers
      .flatMap((p) => [
        Date.parse(p.nextRefreshAt || ""),
        Date.parse(p.resetCards?.nextRefreshAt || ""),
      ])
      .filter(Number.isFinite);
    if (!next.length) return;
    const timer = setTimeout(
      () => {
        if (document.visibilityState === "visible") void load();
      },
      error ? 60000 : Math.max(1000, Math.min(...next) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [data, busy, error, load]);
  const [attentionOnly, setAttentionOnly] = useState(false);
  const summary = quotaSummary(data?.providers || [], now);
  return (
    <section className="quota-page live-module-page page-pad" aria-busy={busy}>
      <header className="page-heading">
        <div>
          <h1>{translate("额度 / 重置")}</h1>
          <p>{translate("查看套餐窗口与账户余额，按真实数据规划使用。")}</p>
        </div>
        <div className="grow" />
        <Button icon="refresh" onClick={() => void load(true)} disabled={busy}>
          {busy ? translate("正在同步…") : translate("刷新额度")}
        </Button>
      </header>
      {error && (
        <div className="quota-message warning" role="alert">
          {translate(error)}{" "}
          <Button onClick={() => void load()}>{translate("重试")}</Button>
          {data && (
            <span>
              {translate("本页尚未更新，请以各账户最近同步时间为准。")}
            </span>
          )}
        </div>
      )}
      {!data ? (
        busy ? (
          <div className="data-loading" role="status">
            {translate("正在查询服务商额度…")}
          </div>
        ) : (
          !error && <Empty title={translate("尚无额度数据")} />
        )
      ) : (
        <>
          <div className="quota-summary">
            <div>
              <Icon name="database" />
              <span>{translate("已同步账户")}</span>
              <strong>
                {summary.ready}
                <small> / {data.providers.length}</small>
              </strong>
              <p>{translate("仅计本次正常同步的服务商")}</p>
            </div>
            <div>
              <Icon name="clock" />
              <span>{translate("3 天内重置")}</span>
              <strong>
                {summary.soon}
                <small> {translate("个窗口")}</small>
              </strong>
              <p>{translate("按服务商返回的实际重置时间")}</p>
            </div>
            <div>
              <Icon name="alert" />
              <span>{translate("需要关注")}</span>
              <strong>
                {summary.attention}
                <small> {translate("个账户")}</small>
              </strong>
              <p>{translate("用量 ≥80%、不可用或同步异常")}</p>
            </div>
          </div>
          <label className="quota-filter">
            <input
              type="checkbox"
              checked={attentionOnly}
              onChange={(e) => setAttentionOnly(e.target.checked)}
            />
            {translate("仅看需要关注的账户")} ({summary.attention})
          </label>
          {attentionOnly && !summary.attention && (
            <p className="list-empty" role="status">
              {translate("没有匹配结果")}
            </p>
          )}
          <div className="quota-provider-list">
            {data.providers
              .filter((p) => !attentionOnly || needsAttention(p))
              .map((item) => (
                <ProviderCard key={item.provider} item={item} now={now} />
              ))}
          </div>
          <details className="quota-help">
            <summary>{translate("额度与同步说明")}</summary>
            <p className="quota-explainer">
              {translate(
                "套餐额度、API 余额与 Token 消耗分别统计。仅展示当前用户与工作区已关联账户的数据。",
              )}
            </p>
            <p className="quota-footnote">
              {translate(
                "页面可见时自动同步，通常每 5 分钟更新；手动刷新间隔至少 30 秒，限流期间遵循冷却时间。Codex、GLM 与 Devin 的用量接口可能随服务商调整。",
              )}
            </p>
          </details>
        </>
      )}
      <QueryHistory rows={history.rows} error={history.error} kind="quota" />
    </section>
  );
}
