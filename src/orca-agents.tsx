import { useState } from "react";
import { api, ApiError, errorText, jsonBody } from "./api";
import { t, getLocale } from "./i18n";
import type { AppContext } from "./live";
import { useManagementRead } from "./management-issues";
import { OrcaBotCreate } from "./orca-bot-create";
import { orcaPath, type OrcaBot, type OrcaTarget } from "./orca-chat-model";
import { OrcaAvatar } from "./orca-identity";
import { OrcaBotSettings } from "./orca-settings";
import { Button, Empty, IconButton, SearchBox } from "./ui";

type Entry = OrcaBot & { key: string; canManage: boolean };
type Directory = { bots: Entry[]; agents: string[] };
const listPath = "/agents/orca";

export function AgentSourcePicker({
  ctx,
  orca = false,
}: {
  ctx: AppContext;
  orca?: boolean;
}) {
  return (
    <nav className="agent-source-picker" aria-label={t("智能体来源")}>
      <button aria-pressed={!orca} onClick={() => ctx.go("/agents")}>
        Multica
      </button>
      <button aria-pressed={orca} onClick={() => ctx.go(listPath)}>
        Orca
      </button>
    </nav>
  );
}

export function OrcaAgents({
  ctx,
  selected,
}: {
  ctx: AppContext;
  selected?: string;
}) {
  const workspace = ctx.workspace.id;
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [opening, setOpening] = useState(false);
  const { data, error, loading, reload } = useManagementRead<Directory | null>(
    ctx,
    "orca-bots",
    null,
    async (signal) => {
      try {
        return await api<Directory>("/app/orca/bots", workspace, { signal });
      } catch (e) {
        if (e instanceof ApiError && e.status === 403) return null;
        throw e;
      }
    },
  );
  const canCreate = !!data?.agents.length;
  const bot = data?.bots.find((b) => b.key === selected);
  const query = search.trim().toLowerCase();
  const visible = (data?.bots || [])
    .filter(
      (b) =>
        (!status || (b.paused ? "paused" : "enabled") === status) &&
        (b.name + " " + (b.agent || "")).toLowerCase().includes(query),
    )
    .sort((a, b) => a.name.localeCompare(b.name, getLocale()));
  const notice =
    error ||
    (loading
      ? t("正在加载…")
      : !data && t("当前工作区未连接 Orca 或没有访问权限。"));
  const create = () => ctx.go(listPath + "/new");
  async function chat(entry: Entry) {
    setOpening(true);
    try {
      const target = await api<OrcaTarget>(
        "/app/orca/bot",
        workspace,
        jsonBody({ botId: entry.id }),
      );
      ctx.go(orcaPath(target));
    } catch (e) {
      ctx.notify(errorText(e));
    } finally {
      setOpening(false);
    }
  }
  return (
    <>
      <aside className="secondary agent-sidebar orca-agents">
        <div className="sidebar-heading">
          <h1>{t("智能体")}</h1>
          <IconButton
            icon="refresh"
            title={t("刷新")}
            disabled={loading}
            onClick={reload}
          />
          {canCreate && (
            <Button primary icon="plus" onClick={create}>
              {t("创建 Bot")}
            </Button>
          )}
        </div>
        <AgentSourcePicker ctx={ctx} orca />
        <div className="sidebar-search">
          <SearchBox
            value={search}
            onChange={setSearch}
            placeholder={t("搜索 Bot 名称或运行时…")}
          />
        </div>
        <select
          className="status-filter"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label={t("按状态筛选")}
        >
          <option value="">{t("全部状态")}</option>
          <option value="enabled">{t("已启用")}</option>
          <option value="paused">{t("已暂停")}</option>
        </select>
        <div className="sidebar-scroll agent-groups">
          {(!data || error) && (
            <p className="list-empty" role="status">
              {notice}
            </p>
          )}
          {data && (
            <details open>
              <summary>Orca Bot ({visible.length})</summary>
              {visible.map((b) => (
                <div
                  key={b.key}
                  className={`agent-list-row ${selected === b.key ? "active" : ""}`}
                >
                  <button
                    className="agent-select"
                    aria-current={selected === b.key ? "page" : undefined}
                    onClick={() => ctx.go(listPath + "/" + b.key)}
                  >
                    <OrcaAvatar bot={b} name={b.name} workspace={workspace} />
                    <div className="row-text">
                      <strong>{b.name}</strong>
                      <span>
                        {b.agent || "Orca"}
                        {!b.canManage && " · " + t("仅可私聊")}
                      </span>
                    </div>
                    <span
                      className="agent-state"
                      data-state={b.paused ? "paused" : "online"}
                    >
                      {b.paused ? t("已暂停") : t("已启用")}
                    </span>
                  </button>
                </div>
              ))}
              {!visible.length && (
                <p className="list-empty" role="status">
                  {query || status
                    ? t("没有匹配结果")
                    : t("暂无可见的 Orca Bot")}
                </p>
              )}
            </details>
          )}
        </div>
      </aside>
      <main id="main-content" className="orca-agent-panel" key={selected}>
        {selected === "new" && canCreate ? (
          <OrcaBotCreate
            workspace={workspace}
            agents={data.agents}
            onCancel={() => ctx.go(listPath)}
            onManage={(key) => {
              setSearch("");
              setStatus("");
              reload();
              ctx.go(listPath + "/" + key);
            }}
          />
        ) : bot ? (
          <section className="live-module-page page-pad agent-profile">
            <header className="page-heading">
              <OrcaAvatar bot={bot} name={bot.name} workspace={workspace} />
              <div className="grow">
                <h1>{bot.name}</h1>
                <p>
                  {bot.agent || "Orca"} ·{" "}
                  {bot.paused ? t("已暂停") : t("已启用")}
                </p>
              </div>
              <Button
                primary
                icon="chat"
                disabled={opening}
                onClick={() => void chat(bot)}
              >
                {t("开始私聊")}
              </Button>
            </header>
            {bot.canManage ? (
              <OrcaBotSettings
                endpoint={"/app/orca/bots/" + bot.key}
                workspace={workspace}
                onSaved={reload}
              />
            ) : (
              <p>{t("你可以与此 Bot 私聊，当前账号没有修改设置的权限。")}</p>
            )}
          </section>
        ) : (
          <Empty
            icon="bot"
            title={
              notice ||
              (selected
                ? t("此 Bot 不可用或没有访问权限。")
                : t("选择一个 Orca Bot 查看设置"))
            }
          >
            {notice || selected ? (
              <Button onClick={reload} disabled={loading}>
                {t("刷新")}
              </Button>
            ) : (
              canCreate && (
                <Button primary icon="plus" onClick={create}>
                  {t("创建 Bot")}
                </Button>
              )
            )}
          </Empty>
        )}
      </main>
    </>
  );
}
