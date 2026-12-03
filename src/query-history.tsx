import { boundStorageKey } from "./bound-storage";
import type { Context } from "../contracts/management/index";
import { getLocale } from "./i18n.ts";
import { t as translate } from "./i18n.ts";
import { TokenCount } from "./token-count";
import type { TokenUnit } from "./token-count-format";
import { useCallback, useEffect, useState } from "react";
import {
  appendQuerySnapshot,
  compareQuerySnapshots,
  parseQueryHistory,
  queryHistoryKey,
  type QuerySnapshot,
} from "./query-history-model";
import { Button } from "./ui";
export function useQueryHistory(
  user: string,
  workspace: string,
  context?: Context,
) {
  const key = context
    ? boundStorageKey(
        localStorage,
        context,
        "query-history",
        queryHistoryKey(user, workspace),
      )
    : JSON.stringify(["query-history", user, workspace]);
  const [state, setState] = useState(() => ({
      key,
      rows: (() => {
        try {
          return parseQueryHistory(localStorage.getItem(key));
        } catch {
          return [];
        }
      })(),
    })),
    [error, setError] = useState("");
  useEffect(() => {
    const read = () => {
      try {
        setState({ key, rows: parseQueryHistory(localStorage.getItem(key)) });
      } catch {
        setError(translate("无法读取本机查询记录。"));
      }
    };
    read();
    window.addEventListener("acs-query-history", read);
    window.addEventListener("storage", read);
    return () => {
      window.removeEventListener("acs-query-history", read);
      window.removeEventListener("storage", read);
    };
  }, [key]);
  const save = useCallback(
    async (snapshot: Omit<QuerySnapshot, "id" | "version" | "at">) => {
      try {
        const item: QuerySnapshot = {
          ...snapshot,
          id: crypto.randomUUID(),
          version: 1,
          at: new Date().toISOString(),
        };
        const write = () => {
          const next = appendQuerySnapshot(
            parseQueryHistory(localStorage.getItem(key)),
            item,
          );
          localStorage.setItem(key, JSON.stringify(next));
          setState({ key, rows: next });
          setError("");
          window.dispatchEvent(new Event("acs-query-history"));
        };
        if (navigator.locks)
          await navigator.locks.request("acs-query-history:" + key, write);
        else write();
      } catch {
        setError(
          translate("本次结果未保存：本机存储不可用或已满，请导出核验。"),
        );
      }
    },
    [key],
  );
  return { rows: state.key === key ? state.rows : [], save, error };
}
export function QueryHistory({
  rows,
  error,
  kind,
  tokenUnit = "exact",
}: {
  rows: QuerySnapshot[];
  error: string;
  kind: QuerySnapshot["kind"];
  tokenUnit?: TokenUnit;
}) {
  const [selected, setSelected] = useState<string[]>([]),
    [shown, setShown] = useState(6);
  const items = rows.filter((r) => r.kind === kind),
    pair = selected
      .map((id) => items.find((r) => r.id === id))
      .filter(Boolean) as QuerySnapshot[];
  const delta =
    pair.length === 2 ? compareQuerySnapshots(pair[0], pair[1]) : null;
  const label = (key: string) =>
    ({
      days: translate("天数"),
      granularity: translate("统计粒度"),
      start: translate("开始日期"),
      end: translate("结束日期"),
      timezone: translate("时区"),
      runtime: translate("范围"),
      through: translate("截止日期"),
      scope: translate("口径"),
      input_tokens: translate("输入 Tokens"),
      output_tokens: translate("输出 Tokens"),
      cache_read_tokens: translate("缓存读取 Tokens"),
      cache_write_tokens: translate("缓存写入 Tokens"),
      task_count: translate("任务数"),
      total: translate("总 Tokens"),
    })[key] ||
    key
      .split(".")
      .map((part) => translate(part))
      .join(".");
  const fmt = (n: number | null) =>
    n === null ? translate("未上报") : n.toLocaleString(getLocale());
  const display = (key: string, n: number | null) =>
    kind === "tokens" && (key === "total" || key.endsWith("_tokens")) ? (
      <TokenCount value={n} unit={tokenUnit} />
    ) : (
      fmt(n)
    );
  function download() {
    const a = document.createElement("a"),
      url = URL.createObjectURL(
        new Blob([JSON.stringify(items, null, 2)], {
          type: "application/json",
        }),
      );
    a.href = url;
    a.download = `usage-query-history-${kind}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <section className="query-history" aria-label={translate("查询记录与对比")}>
      <header>
        <h2>{translate("查询记录与对比")}</h2>
        <Button onClick={download} disabled={!items.length}>
          {translate("导出记录")}
        </Button>
      </header>
      <p>
        {translate(
          "成功查询后自动保存在当前浏览器，按账号和工作区隔离，最多保留 100 次、2 MiB。选择两次相同口径的查询核对差值。",
        )}
      </p>
      {error && <p role="alert">{translate(error)}</p>}
      <div className="issue-table-scroll">
        <table className="live-issue-table">
          <thead>
            <tr>
              <th>{translate("对比")}</th>
              <th>{translate("查询时间")}</th>
              <th>{translate("范围 / 口径")}</th>
              <th>{translate("数值快照")}</th>
            </tr>
          </thead>
          <tbody>
            {items.slice(0, shown).map((r) => (
              <tr key={r.id}>
                <td>
                  <label className="query-history-select">
                    <input
                      aria-label={translate("选择查询 {0}", [r.at])}
                      type="checkbox"
                      checked={selected.includes(r.id)}
                      onChange={(e) =>
                        setSelected((ids) =>
                          e.target.checked
                            ? [...ids.slice(-1), r.id]
                            : ids.filter((id) => id !== r.id),
                        )
                      }
                    />
                  </label>
                </td>
                <td>{new Date(r.at).toLocaleString(getLocale())}</td>
                <td>
                  {Object.entries(r.params).map(([k, v]) => (
                    <div key={k}>
                      {label(k)}：
                      {v === "workspace"
                        ? translate("整个工作区")
                        : k === "granularity" && v === "hour"
                          ? translate("按小时")
                          : k === "scope"
                            ? translate(v)
                            : v}
                    </div>
                  ))}
                </td>
                <td>
                  <details>
                    <summary>
                      {kind === "tokens" ? (
                        <>
                          {translate("总 Tokens")}
                          {display("total", r.numbers.total)}
                        </>
                      ) : (
                        translate("查看各服务商数值")
                      )}
                    </summary>
                    <dl>
                      {Object.entries(r.numbers).map(([k, n]) => (
                        <div key={k}>
                          <dt>{label(k)}</dt>
                          <dd>{display(k, n)}</dd>
                        </div>
                      ))}
                    </dl>
                    <details>
                      <summary>{translate("原始数值明细")}</summary>
                      <pre>{JSON.stringify(r.detail, null, 2)}</pre>
                    </details>
                  </details>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!items.length && <p>{translate("暂无已保存查询。")}</p>}
      {shown < items.length && (
        <Button onClick={() => setShown((n) => n + 6)}>
          {translate("再显示 6 条")}
        </Button>
      )}
      {pair.length === 2 &&
        (delta ? (
          <div className="query-difference">
            <strong>{translate("所选第一条减第二条")}</strong>
            <dl>
              {Object.entries(delta).map(([k, n]) => (
                <div key={k}>
                  <dt>{label(k)}</dt>
                  <dd>
                    {n === null ? (
                      translate("无法比较")
                    ) : (
                      <>
                        {n > 0 ? "+" : ""}
                        {display(k, n)}
                      </>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
            {kind === "quota" && (
              <small>
                {translate(
                  "若服务商重置时间发生变化，差值仅代表快照差，不代表新增消耗；请核对原始明细中的重置时间。",
                )}
              </small>
            )}
          </div>
        ) : (
          <p role="status">
            {translate(
              "范围、时区、运行时或查询口径不同，不能直接计算差值；可展开明细分别核对。",
            )}
          </p>
        ))}
    </section>
  );
}
