import { managementKey } from "./management-client";
import { useEffect, useRef, useState } from "react";
import type { AppContext } from "./live";
import { api, dateLabel, errorText, jsonBody, statusText } from "./api";
import { Avatar, Badge, Button, Empty, Icon, Modal, SearchBox } from "./ui";
import { MessageText } from "./live-chat";
import { t as translate } from "./i18n.ts";
import {
  EMPTY_ACCOUNT_FEED,
  mergeAccountRuns,
  type AccountFeed,
  type AccountRun,
} from "./autopilot-account-model.ts";
function useAccountFeed(
  ctx: AppContext,
  autopilot: string,
  refreshToken: number,
) {
  const identity = managementKey(
    ctx.management.client.context,
    "autopilot",
    autopilot,
  );
  const [state, setState] = useState({
    identity: "",
    data: EMPTY_ACCOUNT_FEED,
    loading: true,
    hasData: false,
    refreshing: false,
    error: "",
  });
  const current = useRef(identity);
  current.current = identity;
  const flight = useRef<AbortController | null>(null),
    request = useRef<(before?: string) => Promise<void>>(async () => {});
  useEffect(() => {
    let active = true;
    const read = async (before = "") => {
      if (flight.current) return;
      const controller = new AbortController();
      flight.current = controller;
      setState((old) => ({
        ...old,
        identity,
        data: old.identity === identity ? old.data : EMPTY_ACCOUNT_FEED,
        loading: old.identity !== identity || !old.hasData,
        hasData: old.identity === identity && old.hasData,
        refreshing: true,
        error: "",
      }));
      try {
        const params = new URLSearchParams();
        if (autopilot) params.set("autopilot", autopilot);
        if (before) params.set("before", before);
        const data = await api<AccountFeed>(
          "/app/autopilot-feed?" + params,
          ctx.workspace.id,
          {
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(20000),
            ]),
          },
        );
        if (!active || current.current !== identity) return;
        if (!Array.isArray(data.automations) || !Array.isArray(data.runs))
          throw Error(translate("自动化结果格式无效，请重试。"));
        setState((old) => ({
          identity,
          data: {
            ...data,
            runs: mergeAccountRuns(
              old.identity === identity ? old.data.runs : [],
              data.runs,
              data.automations,
              data.partial
                .filter((e) => [401, 403, 404, 410].includes(e.status))
                .map((e) => e.id),
            ),
            has_more:
              !data.partial.length &&
              (before || old.identity !== identity || !old.hasData
                ? data.has_more
                : !!old.data.next_cursor),
            next_cursor:
              before || old.identity !== identity || !old.hasData
                ? data.next_cursor
                : old.data.next_cursor,
          },
          hasData: true,
          loading: false,
          refreshing: false,
          error: "",
        }));
      } catch (error) {
        if (
          active &&
          !controller.signal.aborted &&
          current.current === identity
        )
          setState((old) => ({
            identity,
            data: [401, 403, 404, 410].includes(
              (error as { status?: number }).status || 0,
            )
              ? EMPTY_ACCOUNT_FEED
              : old.identity === identity
                ? old.data
                : EMPTY_ACCOUNT_FEED,
            loading: false,
            hasData:
              ![401, 403, 404, 410].includes(
                (error as { status?: number }).status || 0,
              ) &&
              old.identity === identity &&
              old.hasData,
            refreshing: false,
            error: errorText(error),
          }));
      } finally {
        if (flight.current === controller) flight.current = null;
      }
    };
    request.current = read;
    void read();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void read();
    }, 15000);
    const visible = () => {
      if (document.visibilityState === "visible") void read();
    };
    window.addEventListener("focus", visible);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("focus", visible);
      flight.current?.abort();
      flight.current = null;
    };
  }, [identity, refreshToken]);
  return {
    state:
      state.identity === identity
        ? state
        : {
            identity,
            data: EMPTY_ACCOUNT_FEED,
            loading: true,
            refreshing: false,
            error: "",
          },
    reload: () => request.current(),
    more: () => request.current(state.data.next_cursor || ""),
    mark: (run: AccountRun) =>
      setState((old) =>
        old.identity !== identity
          ? old
          : {
              ...old,
              data: {
                ...old.data,
                runs: old.data.runs.map((r) =>
                  r.id === run.id && r.revision === run.revision
                    ? { ...r, unread: false }
                    : r,
                ),
                automations: old.data.automations.map((a) =>
                  a.id === run.autopilot_id &&
                  Date.parse(a.last_run_at || "") ===
                    Date.parse(run.triggered_at)
                    ? { ...a, unread: false }
                    : a,
                ),
              },
            },
      ),
  };
}
export function AutopilotAccount({
  ctx,
  onConfigure,
  onCreate,
  onIssue,
  refreshToken = 0,
}: {
  ctx: AppContext;
  onConfigure: (id: string) => void;
  onCreate: () => void;
  onIssue?: (id: string) => void;
  refreshToken?: number;
}) {
  const [selected, setSelected] = useState(""),
    [search, setSearch] = useState(""),
    [shown, setShown] = useState(12),
    [opened, setOpened] = useState<AccountRun | null>(null);
  const { state, reload, more, mark } = useAccountFeed(
      ctx,
      selected,
      refreshToken,
    ),
    { data } = state;
  const matches = (text: string) =>
    text.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase());
  const accounts = data.automations.filter((a) => matches(a.title));
  const active = data.automations.find((a) => a.id === selected);
  const runs = data.runs.filter((r) =>
    matches(
      (data.automations.find((a) => a.id === r.autopilot_id)?.title || "") +
        " " +
        r.title +
        " " +
        r.text,
    ),
  );
  return (
    <section
      className="autopilot-account-feed"
      aria-label={translate("自动化号")}
    >
      <header className="page-heading">
        <Avatar icon="zap" color="green" />
        <div className="grow">
          <h1>{translate("自动化号")}</h1>
          <p>{translate("最近更新的自动化与触发结果")}</p>
        </div>
        <Button
          icon="refresh"
          onClick={() => void reload()}
          disabled={state.refreshing}
        >
          {translate("刷新")}
        </Button>
        <Button icon="plus" onClick={onCreate}>
          {translate("新建自动化")}
        </Button>
      </header>
      <SearchBox
        value={search}
        onChange={setSearch}
        placeholder={translate("搜索已加载的自动化与结果…")}
      />
      {state.error && (
        <div className="inline-error" role="alert">
          {state.error}
          <Button onClick={() => void reload()}>{translate("重试")}</Button>
        </div>
      )}
      <nav
        className="autopilot-recent-strip"
        aria-label={translate("最近自动化")}
      >
        <button
          className={`autopilot-account-icon ${selected ? "" : "selected"}`}
          aria-pressed={!selected}
          onClick={() => setSelected("")}
        >
          <span className="autopilot-strip-avatar">
            <Icon name="layers" size={25} />
          </span>
          <strong>{translate("全部结果")}</strong>
        </button>
        {accounts.slice(0, shown).map((a) => (
          <button
            className={`autopilot-account-icon ${selected === a.id ? "selected" : ""}`}
            key={a.id}
            aria-pressed={selected === a.id}
            aria-label={`${a.title}${a.unread ? " · " + translate("未读") : ""}`}
            onClick={() => setSelected(a.id)}
            title={a.title}
          >
            <span className="autopilot-strip-avatar" aria-hidden="true">
              {Array.from(a.title)[0] || <Icon name="zap" />}
              {a.unread && <i className="autopilot-unread-dot" />}
            </span>
            <strong>{a.title}</strong>
            <time>{a.last_run_at ? dateLabel(a.last_run_at) : "—"}</time>
          </button>
        ))}
        {accounts.length > shown && (
          <button
            className="autopilot-account-icon"
            onClick={() => setShown((n) => n + 12)}
          >
            <span className="autopilot-strip-avatar">
              <Icon name="more" />
            </span>
            <strong>{translate("更多自动化")}</strong>
          </button>
        )}
      </nav>
      <div className="autopilot-results-heading">
        <h2>{active?.title || translate("最新触发结果")}</h2>
        {active && (
          <Button icon="settings" onClick={() => onConfigure(active.id)}>
            {translate("查看配置")}
          </Button>
        )}
        {state.refreshing && (
          <span role="status">{translate("正在更新…")}</span>
        )}
      </div>
      {!!data.partial.length && (
        <p className="inline-error" role="status">
          {translate("部分自动化结果暂时无法读取，重试后继续加载。")}
          <Button onClick={() => void reload()}>{translate("重试")}</Button>
        </p>
      )}
      {state.loading ? (
        <p role="status">{translate("正在读取自动化结果…")}</p>
      ) : (
        <div className="autopilot-result-list">
          {runs.map((run) => {
            const a = data.automations.find((a) => a.id === run.autopilot_id);
            return (
              <article
                key={run.id}
                className={`autopilot-result-card ${run.unread ? "unread" : ""}`}
                data-run-id={run.id}
              >
                <header>
                  <span className="autopilot-card-avatar" aria-hidden="true">
                    {Array.from(a?.title || "")[0] || <Icon name="zap" />}
                    {run.unread && <i className="autopilot-unread-dot" />}
                  </span>
                  <button
                    className="autopilot-source-name"
                    onClick={() => setSelected(run.autopilot_id)}
                  >
                    {a?.title}
                  </button>
                  <time dateTime={run.triggered_at}>
                    {dateLabel(run.triggered_at, true)}
                  </time>
                </header>
                <button
                  className="autopilot-result-body"
                  onClick={() => setOpened(run)}
                  aria-label={translate("查看自动化结果：{0}", [
                    run.title || a?.title || "",
                  ])}
                >
                  <div className="autopilot-result-status">
                    <Badge
                      tone={
                        run.status === "failed"
                          ? "red"
                          : run.status === "completed"
                            ? "green"
                            : "gray"
                      }
                    >
                      {statusText[run.status] || run.status}
                    </Badge>
                    <small>
                      {translate(
                        {
                          schedule: "定时触发",
                          manual: "手动触发",
                          webhook: "Webhook 触发",
                        }[run.source] || "其他触发",
                      )}
                    </small>
                  </div>
                  <h3>{run.title || a?.title}</h3>
                  <p>
                    {run.available
                      ? run.text ||
                        translate(
                          ["queued", "running", "dispatched"].includes(
                            run.status,
                          )
                            ? "正在执行，结果生成后会更新。"
                            : "本次运行暂无文字结果。",
                        )
                      : translate("报告暂时不可访问，点击重试。")}
                  </p>
                  <span>
                    {translate("查看结果")}
                    <Icon name="right" size={15} />
                  </span>
                </button>
                <footer>
                  <Button onClick={() => onConfigure(run.autopilot_id)}>
                    {translate("自动化配置")}
                  </Button>
                  {run.unread && <small>{translate("未读")}</small>}
                </footer>
              </article>
            );
          })}
        </div>
      )}
      {!state.loading && !runs.length && !state.error && (
        <Empty
          icon="zap"
          title={
            search ? translate("没有匹配的结果") : translate("还没有触发结果")
          }
          subtitle={translate("自动化触发后，运行结果会按时间显示在这里。")}
        />
      )}
      {data.has_more && !search && data.runs.length < 200 && (
        <Button onClick={() => void more()} disabled={state.refreshing}>
          {translate("加载更早结果")}
        </Button>
      )}
      {data.runs.length >= 200 && (
        <p className="list-empty">
          {translate("已显示最近 200 条结果；更早记录可从自动化配置查看。")}
        </p>
      )}
      {opened && (
        <AccountReport
          key={managementKey(
            ctx.management.client.context,
            "autopilot-run",
            opened.id,
          )}
          ctx={ctx}
          run={opened}
          onClose={() => setOpened(null)}
          onRead={mark}
          onIssue={onIssue}
        />
      )}
    </section>
  );
}
function AccountReport({
  ctx,
  run,
  onClose,
  onRead,
  onIssue,
}: {
  ctx: AppContext;
  run: AccountRun;
  onClose: () => void;
  onRead: (r: AccountRun) => void;
  onIssue?: (id: string) => void;
}) {
  const [report, setReport] = useState<AccountRun | null>(null),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0);
  const callback = useRef(onRead);
  callback.current = onRead;
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setError("");
    setReport(null);
    void api<AccountRun>(
      "/app/autopilot-report?" +
        new URLSearchParams({ autopilot: run.autopilot_id, run: run.id }),
      ctx.workspace.id,
      { signal: controller.signal },
    )
      .then(async (data) => {
        if (!active) return;
        setReport(data);
        try {
          await api(
            "/app/autopilot-read",
            ctx.workspace.id,
            jsonBody({
              autopilot_id: run.autopilot_id,
              run_id: run.id,
              revision: data.revision,
            }),
          );
          if (active) callback.current(data);
        } catch (e) {
          if (active) setError(errorText(e));
        }
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [run.id, ctx.user.id, ctx.workspace.id, revision]);
  return (
    <Modal
      title={report?.title || translate("自动化触发结果")}
      onClose={onClose}
      wide
    >
      <div className="autopilot-report-detail">
        <p>
          <Badge tone={run.status === "failed" ? "red" : "blue"}>
            {statusText[report?.status || run.status] || run.status}
          </Badge>{" "}
          · {dateLabel(run.triggered_at, true)}
        </p>
        {error && (
          <p className="inline-error" role="alert">
            {error}
            <Button onClick={() => setRevision((n) => n + 1)}>
              {translate("重试")}
            </Button>
          </p>
        )}
        {report ? (
          <>
            <MessageText
              text={report.text || translate("本次运行暂无文字结果。")}
              onIssue={onIssue}
            />
            {report.truncated && (
              <p role="status">
                {translate("报告内容较长或上游已截断，请从来源查看完整记录。")}
              </p>
            )}
            {report.issue_id && onIssue && (
              <Button onClick={() => onIssue(report.issue_id!)}>
                {translate("查看报告 Issue")}
              </Button>
            )}
          </>
        ) : (
          !error && <p role="status">{translate("正在读取自动化结果…")}</p>
        )}
      </div>
    </Modal>
  );
}
