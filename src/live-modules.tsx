import { StatusFilter } from "./status-filter";
import { filterMachines, runtimeMachines } from "./runtime-machines";
import { RuntimeProviderIcon } from "./runtime-provider-icon";
import { AgentSourcePicker, OrcaAgents } from "./orca-agents";
import { AgentsModule } from "./management-agents";
import { ProjectsModule } from "./management-projects";
import {
  MulticaAgentActions,
  MulticaAgentDetails,
} from "./multica-agent-controls";
import { multicaClient } from "./multica-client";
import { can } from "./management-client";
import { boundStorageKey } from "./bound-storage";
import { IssuesModule } from "./management-issues";
export { IssueDialog } from "./management-issues";
import { FileExplorer } from "./file-explorer";
import {
  hourlyEndpoint,
  readHourlyAvailability,
  hourlyRecords,
  hourlyPoints,
  type HourlyAvailability,
} from "./usage-hourly";
import { AutopilotAccount } from "./autopilot-account";
import { UsageTrend } from "./usage-trend";
import {
  calendarDate,
  shiftDate,
  usageRange,
  filterUsage,
  usagePoints,
  usageEndpoints,
  dailyUsageRecords,
} from "./usage-date-range";
import { getLocale } from "./i18n.ts";
import { t as translate } from "./i18n.ts";
import { TokenCount } from "./token-count";
import { formatTokenCount, type TokenUnit } from "./token-count-format";
import { QueryHistory, useQueryHistory } from "./query-history";
import { usePreference } from "./mobile-pages";
import { QuotaPage } from "./quota-page";
import { AgentAvatar } from "./agent-avatar";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Avatar,
  Badge,
  Button,
  Card,
  Empty,
  Icon,
  IconButton,
  Modal,
  RobotIllustration,
  SearchBox,
} from "./ui";
import {
  api,
  activityOrder,
  dateLabel,
  errorText,
  jsonBody,
  statusText,
  type Agent,
  type ChatSession,
  type Project,
  type TaskLog,
} from "./api";
import type { AppContext } from "./live";
import { MessageText } from "./live-chat";

function useRemote<T>(
  endpoint: string | null,
  ctx: AppContext,
  initial: T,
  load?: (signal: AbortSignal) => Promise<T>,
) {
  const key = endpoint
    ? JSON.stringify([ctx.management.client.context, endpoint])
    : "";
  const [cache, setCache] = useState<{ key: string; data: T }>({
      key,
      data: initial,
    }),
    [loading, setLoading] = useState(!!endpoint),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0);
  const previousKey = useRef(key);
  useEffect(() => {
    if (!endpoint) {
      setCache({ key, data: initial });
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    if (previousKey.current !== key) {
      setLoading(true);
      setCache({ key, data: initial });
      previousKey.current = key;
    }
    setError("");
    void (
      load
        ? load(controller.signal)
        : api<T>(endpoint, ctx.workspace.id, { signal: controller.signal })
    )
      .then((value) => {
        if (!controller.signal.aborted) setCache({ key, data: value });
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorText(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [key, revision, ctx.dataVersion]);
  return {
    data: cache.key === key ? cache.data : initial,
    setData: (value: T) => setCache({ key, data: value }),
    loading: loading || cache.key !== key,
    error,
    reload: () => setRevision((v) => v + 1),
  };
}

function State({
  loading,
  error,
  retry,
  children,
}: {
  loading: boolean;
  error: string;
  retry: () => void;
  children: ReactNode;
}) {
  return loading ? (
    <div className="data-loading" role="status">
      <Icon name="loader" />
      {translate("正在加载…")}
    </div>
  ) : error ? (
    <Empty
      title={translate("加载失败")}
      subtitle={translate(error)}
      icon="alert"
    >
      <Button onClick={retry}>{translate("重新加载")}</Button>
    </Empty>
  ) : (
    <>{children}</>
  );
}
function Menu({
  ctx,
  path,
  items,
  title = "",
}: {
  ctx: AppContext;
  path: string;
  items: string[][];
  title?: string;
}) {
  return (
    <aside className="secondary menu-sidebar">
      <h1>{title}</h1>
      {items.map(([label, icon, target]) => (
        <button
          aria-current={path.startsWith(target) ? "page" : undefined}
          className={`menu-item ${path.startsWith(target) ? "active" : ""}`}
          key={target}
          onClick={() => ctx.go(target)}
        >
          <Icon name={icon} size={24} />
          {label}
        </button>
      ))}
    </aside>
  );
}

export type UsageFilterMemory = {
  current?: {
    tokenUnit: TokenUnit;
    preset: string;
    period: string;
    search: string;
    customStart: string;
    customEnd: string;
  };
};

export function LiveModules({
  ctx,
  path,
  usageFilters,
}: {
  ctx: AppContext;
  path: string;
  usageFilters: UsageFilterMemory;
}) {
  const parts = path.split("?")[0].split("/").filter(Boolean);
  if (parts[0] === "agents" && parts[1] === "orca") {
    return can(ctx.management.capabilities, "extensions.multica") ? (
      <OrcaAgents
        key={JSON.stringify(ctx.management.client.context)}
        ctx={ctx}
        selected={parts[2]}
      />
    ) : <AgentsModule ctx={ctx} config={false} />;
  }
  if (parts[0] === "agents")
    return (
      <AgentsModule
        ctx={ctx}
        id={parts[1] ? decodeURIComponent(parts[1]) : undefined}
        config={parts[2] === "config"}
        slots={
          can(ctx.management.capabilities, "extensions.multica")
            ? {
                sourcePicker: <AgentSourcePicker ctx={ctx} />,
                avatar: (agent, size) => (
                  <AgentAvatar
                    agent={ctx.agents.find((a) => a.id === agent.id)}
                    size={size}
                  />
                ),
                actions: (agent, changed) => (
                  <MulticaAgentActions
                    ctx={ctx}
                    agent={agent}
                    changed={changed}
                  />
                ),
                details: (agent, tab, changed) => (
                  <MulticaAgentDetails
                    ctx={ctx}
                    agent={agent}
                    tab={tab}
                    changed={changed}
                  />
                ),
                tabs: [
                  ...(can(
                    ctx.management.capabilities,
                    "extensions.agentConfiguration",
                  ) ||
                  can(ctx.management.capabilities, "extensions.agentBindings")
                    ? [{ key: "config", label: "配置与能力" }]
                    : []),
                  ...(can(ctx.management.capabilities, "extensions.execution")
                    ? [{ key: "activity", label: "最近活动" }]
                    : []),
                ],
                groupChat: can(ctx.management.capabilities, "extensions.chat")
                  ? () => ctx.go("/chat?new=group")
                  : undefined,
              }
            : undefined
        }
      />
    );
  if (parts[0] === "tools")
    return (
      <>
        <Menu
          ctx={ctx}
          path={path}
          title={translate("工具")}
          items={[
            ["MCP", "box", "/tools/mcp"],
            ["Skills", "layers", "/tools/skills"],
          ]}
        />
        <main id="main-content">
          <ToolsModule ctx={ctx} kind={parts[1] || "mcp"} id={parts[2]} />
        </main>
      </>
    );
  if (parts[0] === "workspace")
    return (
      <>
        <Menu
          ctx={ctx}
          path={path}
          items={[
            ...(ctx.management.capabilities["extensions.multica"]?.available ||
            ctx.management.capabilities["projects.list"]?.available
              ? [["Projects", "folder", "/workspace/projects"]]
              : []),
            ...(ctx.management.capabilities["extensions.multica"]?.available
              ? [["Autopilots", "zap", "/workspace/automations"]]
              : []),
            ["Issues", "alert", "/workspace/issues"],
          ]}
        />
        <main id="main-content">
          {parts[1] === "issues" ? (
            <IssuesModule ctx={ctx} />
          ) : parts[1] === "automations" ? (
            <Automations ctx={ctx} />
          ) : (
            <ProjectsBridge
              ctx={ctx}
              id={parts[2] ? decodeURIComponent(parts[2]) : undefined}
            />
          )}
        </main>
      </>
    );
  if (parts[0] === "files")
    return (
      <main id="main-content" className="runtime-file-main">
        <FileExplorer
          ctx={ctx}
          standalone
          navigationRoot="/files"
          onClose={() => ctx.go("/agents")}
        />
      </main>
    );
  if (parts[0] === "runtimes")
    return <RuntimeModule ctx={ctx} id={parts[1]} tab={parts[2]} />;
  if (parts[0] === "statistics")
    return (
      <>
        <Menu
          ctx={ctx}
          path={path}
          title={translate("统计")}
          items={[
            [translate("额度 / 重置"), "clock", "/statistics/quota"],
            [translate("Token 用量"), "database", "/statistics/usage"],
          ]}
        />
        <main id="main-content">
          {parts[1] !== "usage" ? (
            <QuotaPage ctx={ctx} key={`${ctx.user.id}:${ctx.workspace.id}`} />
          ) : (
            <Statistics ctx={ctx} filters={usageFilters} />
          )}
        </main>
      </>
    );
  return (
    <main>
      <Empty title={translate("页面不存在")}>
        <Button onClick={() => ctx.go("/chat")}>{translate("回到聊天")}</Button>
      </Empty>
    </main>
  );
}

interface LibraryItem {
  id: string;
  name: string;
  description?: string;
  transport?: string;
  enabled?: boolean;
  content?: string;
  files?: { id: string; path: string; content: string }[];
  updated_at?: string;
}
function ToolsModule({
  ctx,
  kind,
  id,
}: {
  ctx: AppContext;
  kind: string;
  id?: string;
}) {
  const skill = kind === "skills",
    endpoint = skill
      ? "/api/skills"
      : `/api/workspaces/${ctx.workspace.id}/mcp-servers`;
  const library = useRemote<LibraryItem[]>(endpoint, ctx, []),
    detail = useRemote<LibraryItem | null>(
      skill && id ? `/api/skills/${id}` : null,
      ctx,
      null,
    );
  const [search, setSearch] = useState(""),
    [edit, setEdit] = useState(false),
    [creating, setCreating] = useState(false),
    [request, setRequest] = useState(false),
    [busy, setBusy] = useState(false);
  const results = library.data.filter((x) =>
    `${x.name} ${x.description || ""} ${x.transport || ""}`
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const item = skill ? detail.data : library.data.find((x) => x.id === id);
  return (
    <section className="live-module-page page-pad">
      <header className="page-heading">
        <h1>{item?.name || (skill ? "Skills" : "MCP")}</h1>
        <div className="grow" />
        {id && (
          <Button onClick={() => ctx.go(`/tools/${kind}`)}>
            {translate("返回列表")}
          </Button>
        )}
        <Button icon="plus" primary onClick={() => setCreating(true)}>
          {translate("新建")}
          {skill ? translate("技能") : "MCP"}
        </Button>
      </header>
      <State
        loading={library.loading || (skill && !!id && detail.loading)}
        error={library.error || detail.error}
        retry={() => {
          library.reload();
          detail.reload();
        }}
      >
        {!id ? (
          <>
            <SearchBox
              value={search}
              onChange={setSearch}
              placeholder={
                skill
                  ? translate("搜索技能名称、描述…")
                  : translate("搜索 MCP 服务…")
              }
            />
            <h2 className="section-title">
              {search
                ? translate("匹配结果（")
                : translate("全部") +
                  (skill ? translate("技能") : translate("服务")) +
                  "（"}
              {results.length}）
            </h2>
            <div className="tool-live-grid">
              {results.map((x) => (
                <button
                  className="live-tool-card"
                  key={x.id}
                  onClick={() => ctx.go(`/tools/${kind}/${x.id}`)}
                >
                  <Avatar icon={skill ? "layers" : "box"} color="blue" />
                  <span>
                    <strong>{x.name}</strong>
                    {x.transport && <Badge tone="blue">{x.transport}</Badge>}
                    <p>
                      {x.description ||
                        (skill
                          ? translate("工作区技能")
                          : translate("配置已保存"))}
                    </p>
                    <small>
                      {x.updated_at
                        ? translate("更新于 {0}", [
                            dateLabel(x.updated_at, true),
                          ])
                        : ""}
                    </small>
                  </span>
                  <Icon name="right" />
                </button>
              ))}
            </div>
            {!!library.data.length && !results.length && (
              <p className="list-empty" role="status">
                {translate("没有匹配结果")}
              </p>
            )}
            {!library.data.length && (
              <Empty
                title={
                  skill
                    ? translate("工作区暂无技能")
                    : translate("工作区暂无 MCP 服务")
                }
                subtitle={translate("添加后可在智能体配置中关联。")}
                icon="plug"
              />
            )}
          </>
        ) : item ? (
          <>
            <div className="live-detail-grid">
              <Card
                title={translate("基本信息")}
                icon={skill ? "layers" : "box"}
                action={
                  <Button icon="edit" onClick={() => setEdit(true)}>
                    {translate("编辑")}
                  </Button>
                }
              >
                <dl className="detail-pairs">
                  <dt>{translate("名称")}</dt>
                  <dd>{item.name}</dd>
                  <dt>{skill ? translate("简介") : translate("传输方式")}</dt>
                  <dd>
                    {skill
                      ? item.description || translate("未填写")
                      : item.transport}
                  </dd>
                  <dt>{translate("更新时间")}</dt>
                  <dd>{dateLabel(item.updated_at, true)}</dd>
                  <dt>{translate("状态")}</dt>
                  <dd>
                    {skill
                      ? translate("工作区已安装")
                      : translate("配置已保存")}
                  </dd>
                </dl>
                <p className="settings-note">
                  {skill
                    ? translate(
                        "技能依赖是否满足，以运行环境和实际执行结果为准。",
                      )
                    : translate(
                        "配置存在不代表已连接成功，实际能力由绑定智能体的执行结果确认。",
                      )}
                </p>
              </Card>
              <Card title={translate("关联智能体")} icon="bot">
                <p>
                  {translate("在智能体的“工具与能力”中关联此")}
                  {skill ? translate("技能") : translate("MCP 服务")}。
                </p>
                <Button onClick={() => ctx.go("/agents")}>
                  {translate("前往智能体")}
                </Button>
              </Card>
            </div>
            {skill && (
              <Card
                title="SKILL.md"
                icon="file"
                action={
                  <Button
                    disabled={busy}
                    icon="refresh"
                    onClick={() => {
                      setBusy(true);
                      void api(
                        `/api/skills/${item.id}/refresh`,
                        ctx.workspace.id,
                        jsonBody({}),
                      )
                        .then(() => {
                          detail.reload();
                          library.reload();
                        })
                        .catch((e) => ctx.notify(errorText(e)))
                        .finally(() => setBusy(false));
                    }}
                  >
                    {translate("从来源更新")}
                  </Button>
                }
              >
                <pre className="skill-content">
                  {item.content || translate("文件内容为空")}
                </pre>
                {item.files?.map((f) => (
                  <details key={f.id}>
                    <summary>{f.path}</summary>
                    <pre className="skill-content">{f.content}</pre>
                  </details>
                ))}
              </Card>
            )}
          </>
        ) : (
          <Empty title={translate("工具不存在或无权访问")} />
        )}
      </State>
      {(creating || edit) && (
        <ToolForm
          ctx={ctx}
          kind={kind}
          item={creating ? undefined : item}
          onClose={() => {
            setCreating(false);
            setEdit(false);
          }}
          onSaved={() => {
            setCreating(false);
            setEdit(false);
            library.reload();
            detail.reload();
          }}
        />
      )}
    </section>
  );
}
function ToolForm({
  ctx,
  kind,
  item,
  onClose,
  onSaved,
}: {
  ctx: AppContext;
  kind: string;
  item?: LibraryItem | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const skill = kind === "skills";
  const [name, setName] = useState(item?.name || ""),
    [description, setDescription] = useState(item?.description || ""),
    [content, setContent] = useState(item?.content || ""),
    [config, setConfig] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <Modal
      className="tool-editor"
      title={`${item ? translate("编辑") : translate("新建")}${skill ? translate("技能") : translate("MCP 服务")}`}
      onClose={onClose}
      wide
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (busy) return;
          setError("");
          let body;
          try {
            if (skill) body = { name, description, content };
            else {
              const parsed = JSON.parse(config);
              if (
                !parsed ||
                Array.isArray(parsed) ||
                typeof parsed !== "object"
              )
                throw Error(translate("MCP 配置必须是 JSON 对象"));
              body = { name, config: parsed };
            }
          } catch (err) {
            setError(errorText(err));
            return;
          }
          setBusy(true);
          const endpoint = skill
            ? `/api/skills${item ? `/${item.id}` : ""}`
            : `/api/workspaces/${ctx.workspace.id}/mcp-servers${item ? `/${item.id}` : ""}`;
          void api(
            endpoint,
            ctx.workspace.id,
            jsonBody(body, item ? "PUT" : "POST"),
          )
            .then(onSaved)
            .catch((e) => setError(errorText(e)))
            .finally(() => setBusy(false));
        }}
      >
        <label className="field-label">
          {translate("名称")}
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {skill ? (
          <>
            <label className="field-label">
              {translate("简介")}
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            <label className="field-label">
              {translate("SKILL.md 内容")}
              <textarea
                required
                rows={14}
                value={content}
                onChange={(e) => setContent(e.target.value)}
              />
            </label>
          </>
        ) : (
          <label className="field-label">
            {item
              ? translate("新配置 JSON（整份替换）")
              : translate("配置 JSON")}
            <textarea
              required
              rows={10}
              autoComplete="off"
              spellCheck={false}
              value={config}
              onChange={(e) => setConfig(e.target.value)}
              placeholder={'{"command":"your-command","args":[]}'}
            />
            <small>
              {item
                ? translate(
                    "旧配置为只写数据，不会回显。填写完整新配置后才会替换。",
                  )
                : translate("保存到工作区工具库后，可在智能体配置中进行关联。")}
            </small>
          </label>
        )}
        {error && (
          <p className="inline-error" role="alert">
            {translate(error)}
          </p>
        )}
        <div className="modal-actions">
          <Button onClick={onClose}>{translate("取消")}</Button>
          <Button
            type="submit"
            primary
            disabled={
              busy || !name.trim() || !(skill ? content : config).trim()
            }
          >
            {busy ? translate("保存中…") : translate("保存")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ProjectsBridge({ ctx, id }: { ctx: AppContext; id?: string }) {
  const [create, setCreate] = useState(false);
  return (
    <>
      <ProjectsModule
        ctx={ctx}
        id={id}
        onCreate={
          can(ctx.management.capabilities, "extensions.chat")
            ? () => setCreate(true)
            : undefined
        }
      />
      {create && (
        <RequestChat
          ctx={ctx}
          title={translate("新建项目")}
          prompt={translate(
            "请帮我建立一个项目：\\n\\n项目名称：\\n目标与范围：\\n验收标准：",
          )}
          onClose={() => setCreate(false)}
        />
      )}
    </>
  );
}
function RequestChat({
  ctx,
  title,
  prompt,
  onClose,
}: {
  ctx: AppContext;
  title: string;
  prompt: string;
  onClose: () => void;
}) {
  const [text, setText] = useState(prompt),
    [agent, setAgent] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <Modal title={title} onClose={onClose} wide>
      <p>{translate("选择智能体描述需求，进入聊天后确认发送。")}</p>
      <label className="field-label">
        {translate("执行智能体")}
        <select
          required
          value={agent}
          onChange={(e) => setAgent(e.target.value)}
        >
          <option value="">{translate("请选择智能体")}</option>
          {ctx.agents
            .filter((a) => !a.archived_at)
            .map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
        </select>
      </label>
      <label className="field-label">
        {translate("需求")}
        <textarea
          rows={7}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      {error && (
        <p role="alert" className="inline-error">
          {translate(error)}
        </p>
      )}
      <div className="modal-actions">
        <Button onClick={onClose}>{translate("取消")}</Button>
        <Button
          primary
          disabled={busy || !agent || !text.trim()}
          onClick={() => {
            setBusy(true);
            void multicaClient(ctx.management.client.context)
              .startChat(agent, title)
              .then((result) => result.value)
              .then((s) => {
                const key = boundStorageKey(
                  sessionStorage,
                  ctx.management.client.context,
                  "live-drafts",
                  `acs-live-drafts:${ctx.user.id}:${ctx.workspace.id}`,
                );
                let drafts: Record<string, string> = {};
                try {
                  drafts = JSON.parse(sessionStorage.getItem(key) || "{}");
                } catch {}
                drafts[`session:${s.id}`] = text;
                sessionStorage.setItem(key, JSON.stringify(drafts));
                onClose();
                ctx.go(`/chat/direct/${s.id}`);
              })
              .catch((e) => setError(errorText(e)))
              .finally(() => setBusy(false));
          }}
        >
          {translate("进入对话")}
        </Button>
      </div>
    </Modal>
  );
}

interface Autopilot {
  id: string;
  title: string;
  description?: string;
  status: string;
  assignee_id: string;
  execution_mode: string;
  last_run_at?: string;
  next_run_at?: string;
  trigger_kinds?: string[];
  can_write?: boolean;
}
interface AutopilotRun {
  id: string;
  autopilot_id: string;
  status: string;
  triggered_at: string;
  completed_at?: string;
  failure_reason?: string;
  issue_id?: string;
  task_id?: string;
  result?: unknown;
}
function Automations({
  ctx,
  asAccount = false,
  onIssue,
}: {
  ctx: AppContext;
  asAccount?: boolean;
  onIssue?: (id: string) => void;
}) {
  const query = useRemote<{ autopilots: Autopilot[]; total: number }>(
    asAccount ? null : "/api/autopilots",
    ctx,
    { autopilots: [], total: 0 },
  );
  const [status, setStatus] = useState("");
  const [accountRevision, setAccountRevision] = useState(0);
  const [selected, setSelected] = useState(
      () =>
        new URLSearchParams(location.hash.split("?")[1]).get("automation") ||
        "",
    ),
    [search, setSearch] = useState(""),
    [create, setCreate] = useState(
      () => new URLSearchParams(location.hash.split("?")[1]).get("new") === "1",
    );
  const automations = query.data.autopilots.filter(
    (a) =>
      (!status || a.status === status) &&
      `${a.title} ${a.description || ""} ${a.trigger_kinds?.join(" ") || ""}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  return (
    <section
      className={`live-module-page ${asAccount ? "automation-account" : "workspace-page page-pad"}`}
    >
      {asAccount ? (
        <AutopilotAccount
          ctx={ctx}
          onConfigure={setSelected}
          onCreate={() => setCreate(true)}
          onIssue={onIssue}
          refreshToken={accountRevision}
        />
      ) : (
        <>
          <header className="page-heading">
            <Avatar icon="bot" color="blue" />
            <div className="grow">
              <h1>{asAccount ? translate("自动化号") : "Autopilots"}</h1>
              <p>
                {asAccount
                  ? translate("现有自动化的实际运行与报告")
                  : translate("工作区的自动化任务")}
              </p>
            </div>
            <Button primary icon="plus" onClick={() => setCreate(true)}>
              {translate("新建自动化")}
            </Button>
          </header>
          <div className="catalog-controls">
            <SearchBox
              value={search}
              onChange={setSearch}
              placeholder={translate("搜索自动化…")}
            />
            <StatusFilter
              items={query.data.autopilots}
              value={status}
              onChange={setStatus}
            />
          </div>
          <State
            loading={query.loading}
            error={query.error}
            retry={query.reload}
          >
            <div className="automation-live-list">
              {automations.map((a) => (
                <article className="live-automation-card" key={a.id}>
                  <div className="flex">
                    <Avatar icon="zap" color="peach" />
                    <div className="grow">
                      <h2>{a.title}</h2>
                      <p>{a.description}</p>
                    </div>
                    <Badge tone={a.status === "active" ? "green" : "gray"}>
                      {statusText[a.status] || a.status}
                    </Badge>
                  </div>
                  <div className="automation-facts">
                    <span>
                      {translate("执行者：")}
                      {ctx.agents.find((x) => x.id === a.assignee_id)?.name ||
                        translate("小队 / 智能体")}
                    </span>
                    <span>
                      {translate("触发：")}
                      {a.trigger_kinds?.join(" / ") ||
                        translate("未配置触发器")}
                    </span>
                    <span>
                      {translate("下次执行：")}
                      {a.next_run_at ? dateLabel(a.next_run_at, true) : "—"}
                    </span>
                  </div>
                  <Button onClick={() => setSelected(a.id)}>
                    {translate("查看运行与配置")}
                  </Button>
                </article>
              ))}
            </div>
            {!!query.data.autopilots.length && !automations.length && (
              <p className="list-empty" role="status">
                {translate("没有匹配结果")}
              </p>
            )}
            {!query.data.autopilots.length && (
              <Empty
                title={translate("还没有自动化")}
                subtitle={translate(
                  "通过对话建立自动化后，真实运行结果会显示在这里。",
                )}
                icon="zap"
              />
            )}
          </State>
        </>
      )}
      {selected && (
        <AutomationDialog
          id={selected}
          ctx={ctx}
          onIssue={onIssue}
          onClose={() => {
            setSelected("");
            setAccountRevision((n) => n + 1);
            query.reload();
          }}
        />
      )}
      {create && (
        <RequestChat
          ctx={ctx}
          title={translate("新建自动化")}
          prompt={translate(
            "请帮我创建一个自动化：\n\n任务目标：\n触发条件或时间：\n执行智能体：\n结果交付方式：",
          )}
          onClose={() => setCreate(false)}
        />
      )}
    </section>
  );
}
function AutomationDialog({
  ctx,
  id,
  onClose,
  onIssue,
}: {
  ctx: AppContext;
  id: string;
  onClose: () => void;
  onIssue?: (id: string) => void;
}) {
  const detail = useRemote<{
      autopilot: Autopilot;
      triggers: {
        id: string;
        kind: string;
        enabled: boolean;
        cron?: string;
        cron_expression?: string;
        timezone?: string;
      }[];
    } | null>(`/api/autopilots/${id}`, ctx, null),
    runs = useRemote<{ runs: AutopilotRun[]; total: number }>(
      `/api/autopilots/${id}/runs?limit=20`,
      ctx,
      { runs: [], total: 0 },
    );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [confirm, setConfirm] = useState(false);
  async function action(trigger: boolean) {
    setBusy(true);
    setError("");
    try {
      await api(
        `/api/autopilots/${id}${trigger ? "/trigger" : ""}`,
        ctx.workspace.id,
        jsonBody(
          trigger
            ? {}
            : {
                status:
                  detail.data?.autopilot.status === "active"
                    ? "paused"
                    : "active",
              },
          trigger ? "POST" : "PATCH",
        ),
      );
      detail.reload();
      runs.reload();
      setConfirm(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      className="automation-detail"
      title={detail.data?.autopilot.title || translate("自动化详情")}
      onClose={onClose}
      wide
    >
      <State
        loading={detail.loading}
        error={detail.error}
        retry={detail.reload}
      >
        {detail.data && (
          <>
            <p>{detail.data.autopilot.description}</p>
            <dl className="detail-pairs">
              <dt>{translate("状态")}</dt>
              <dd>
                {statusText[detail.data.autopilot.status] ||
                  detail.data.autopilot.status}
              </dd>
              <dt>{translate("执行方式")}</dt>
              <dd>
                {detail.data.autopilot.execution_mode === "run_only"
                  ? translate("仅运行")
                  : translate("创建 Issue")}
              </dd>
            </dl>
            <h3>{translate("触发器")}</h3>
            {detail.data.triggers.length ? (
              detail.data.triggers.map((t) => (
                <div className="record-row" key={t.id}>
                  <Badge tone="blue">{t.kind}</Badge>
                  <span>
                    {t.cron_expression || t.cron || ""} {t.timezone || ""}
                  </span>
                  <small>
                    {t.enabled ? translate("已启用") : translate("已禁用")}
                  </small>
                </div>
              ))
            ) : (
              <p>{translate("未配置触发器")}</p>
            )}
            <div className="modal-actions">
              <Button
                disabled={busy || detail.data.autopilot.can_write === false}
                onClick={() => void action(false)}
              >
                {detail.data.autopilot.status === "active"
                  ? translate("暂停自动化")
                  : translate("启用自动化")}
              </Button>
              <Button
                primary
                disabled={busy || detail.data.autopilot.can_write === false}
                onClick={() => setConfirm(true)}
              >
                {translate("立即运行")}
              </Button>
            </div>
            {confirm && (
              <div className="action-confirm">
                <p>
                  {translate(
                    "此操作会真实调用执行智能体，并可能创建 Issue。确认运行一次？",
                  )}
                </p>
                <Button onClick={() => setConfirm(false)}>
                  {translate("取消")}
                </Button>
                <Button
                  primary
                  disabled={busy}
                  onClick={() => void action(true)}
                >
                  {translate("确认运行")}
                </Button>
              </div>
            )}
            <h3>{translate("最近运行")}</h3>
            <State
              loading={runs.loading}
              error={runs.error}
              retry={runs.reload}
            >
              {runs.data.runs.map((r) => (
                <div className="run-result-card" key={r.id}>
                  <Badge tone={r.status === "failed" ? "red" : "blue"}>
                    {statusText[r.status] || r.status}
                  </Badge>
                  <time>{dateLabel(r.triggered_at, true)}</time>
                  {r.failure_reason && <p>{r.failure_reason}</p>}
                  {r.result != null && (
                    <pre>
                      {typeof r.result === "string"
                        ? r.result
                        : JSON.stringify(r.result, null, 2)}
                    </pre>
                  )}
                  {r.issue_id && onIssue && (
                    <Button onClick={() => onIssue(r.issue_id!)}>
                      {translate("查看 Issue")}
                    </Button>
                  )}
                </div>
              ))}
              {!runs.data.runs.length && <p>{translate("暂无运行记录")}</p>}
              <small>
                {translate("显示最近 20 次，服务端共")}
                {runs.data.total} {translate("次。")}
              </small>
            </State>
          </>
        )}
      </State>
      {error && (
        <p className="inline-error" role="alert">
          {translate(error)}
        </p>
      )}
    </Modal>
  );
}

export function LiveSystem({
  ctx,
  kind,
  selected,
  onIssue,
}: {
  ctx: AppContext;
  kind: string;
  selected?: string;
  onIssue: (id: string) => void;
}) {
  if (kind === "projects")
    return selected ? (
      <section className="project-account">
        <header className="chat-header">
          <Avatar icon="folder" color="peach" />
          <div>
            <h2>
              {ctx.projects.find((p) => p.id === selected)?.title ||
                translate("项目")}
            </h2>
            <p>{translate("项目号 · Issue 动态")}</p>
          </div>
        </header>
        <div className="account-scroll">
          <IssuesModule ctx={ctx} project={selected} onIssue={onIssue} />
        </div>
      </section>
    ) : (
      <Empty
        title={translate("选择一个项目查看动态")}
        subtitle={translate("项目中的 Issue 状态、进展和讨论集中在这里。")}
        icon="folder"
      />
    );
  if (kind === "automations")
    return (
      <div className="account-scroll">
        <Automations ctx={ctx} asAccount onIssue={onIssue} />
      </div>
    );
  if (kind === "tasks") return <TaskAccount ctx={ctx} onIssue={onIssue} />;
  return <Empty title={translate("系统号不存在")} />;
}
function TaskAccount({
  ctx,
  onIssue,
}: {
  ctx: AppContext;
  onIssue: (id: string) => void;
}) {
  const query = useRemote<
      {
        id: string;
        title: string;
        body?: string;
        issue_id?: string;
        issue_status?: string;
        severity: string;
        read: boolean;
        created_at: string;
      }[]
    >("/api/inbox", ctx, []),
    [filter, setFilter] = useState("all");
  return (
    <section className="task-account">
      <header className="chat-header">
        <Avatar icon="file" color="green" />
        <div>
          <h2>{translate("任务号")}</h2>
          <p>{translate("你的通知与待处理事项")}</p>
        </div>
        <div className="header-actions">
          <Button
            onClick={() => {
              void api(
                "/api/inbox/mark-all-read",
                ctx.workspace.id,
                jsonBody({}),
              )
                .then(query.reload)
                .catch((e) => ctx.notify(errorText(e)));
            }}
          >
            {translate("全部已读")}
          </Button>
        </div>
      </header>
      <div className="live-tabs">
        <button
          className={filter === "all" ? "active" : ""}
          onClick={() => setFilter("all")}
        >
          {translate("全部")}
        </button>
        <button
          className={filter === "unread" ? "active" : ""}
          onClick={() => setFilter("unread")}
        >
          {translate("未读")}
        </button>
        <button
          className={filter === "review" ? "active" : ""}
          onClick={() => setFilter("review")}
        >
          {translate("待审核")}
        </button>
      </div>
      <div className="account-scroll">
        <State loading={query.loading} error={query.error} retry={query.reload}>
          {query.data
            .filter((i) =>
              filter === "unread"
                ? !i.read
                : filter === "review"
                  ? i.issue_status === "in_review"
                  : true,
            )
            .map((i) => (
              <article
                className={`inbox-live-card ${i.read ? "" : "unread"}`}
                key={i.id}
              >
                <small>{dateLabel(i.created_at, true)}</small>
                <h3>{i.title}</h3>
                {i.body && <MessageText text={i.body} />}
                <div className="flex">
                  {i.issue_status && (
                    <Badge tone="blue">
                      {statusText[i.issue_status] || i.issue_status}
                    </Badge>
                  )}
                  {i.issue_id && (
                    <Button
                      onClick={() => {
                        onIssue(i.issue_id!);
                        if (!i.read)
                          void api(
                            `/api/inbox/${i.id}/read`,
                            ctx.workspace.id,
                            jsonBody({}),
                          )
                            .then(query.reload)
                            .catch((e) => ctx.notify(errorText(e)));
                      }}
                    >
                      {translate("查看详情")}
                    </Button>
                  )}
                  {!i.read && (
                    <Button
                      onClick={() =>
                        void api(
                          `/api/inbox/${i.id}/read`,
                          ctx.workspace.id,
                          jsonBody({}),
                        )
                          .then(query.reload)
                          .catch((e) => ctx.notify(errorText(e)))
                      }
                    >
                      {translate("标为已读")}
                    </Button>
                  )}
                </div>
              </article>
            ))}
          {!query.data.length && (
            <Empty
              title={translate("暂时没有通知")}
              subtitle={translate("有新的任务进展时会显示在这里。")}
              icon="bell"
            />
          )}
        </State>
      </div>
    </section>
  );
}

function RuntimeModule({
  ctx,
  id,
  tab,
}: {
  ctx: AppContext;
  id?: string;
  tab?: string;
}) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [expanded, setExpanded] = usePreference<Record<string, boolean>>(
    ctx,
    "runtime-machines",
    {},
  );
  const [filtered, setFiltered] = useState<Record<string, boolean>>({});
  const machines = runtimeMachines(ctx.runtimes);
  const visible = filterMachines(machines, search, status);
  const filtering = Boolean(search.trim() || status);
  const open = filtering ? filtered : expanded;
  const save = filtering ? setFiltered : setExpanded;
  const isOpen = (machine: (typeof machines)[number]) =>
    open[machine.key] ??
    (filtering ||
      machines.length === 1 ||
      machine.runtimes.some((r) => r.id === id));
  const allOpen = visible.every(isOpen);
  const runtime = ctx.runtimes.find((r) => r.id === id);
  return (
    <>
      <aside className="secondary runtime-sidebar">
        <h2>
          {translate("运行时")}
          <small>{translate("只读")}</small>
        </h2>
        <SearchBox
          value={search}
          onChange={(value) => {
            setSearch(value);
            setFiltered({});
          }}
          placeholder={translate("搜索电脑或运行时…")}
        />
        <StatusFilter
          items={ctx.runtimes}
          value={status}
          onChange={(value) => {
            setStatus(value);
            setFiltered({});
          }}
        />
        {visible.length > 0 && (
          <div className="machine-list-tools">
            <span>
              {translate("{0} 个分组 · {1} 个运行时", [
                visible.length,
                visible.reduce((n, machine) => n + machine.runtimes.length, 0),
              ])}
            </span>
            {visible.length > 1 && (
              <button
                onClick={() => {
                  const next = { ...open };
                  for (const machine of visible) next[machine.key] = !allOpen;
                  save(next);
                }}
              >
                {allOpen ? translate("全部收起") : translate("全部展开")}
              </button>
            )}
          </div>
        )}
        <div className="sidebar-scroll runtime-machines">
          {!visible.length && (
            <p className="list-empty" role="status">
              {translate("没有匹配结果")}
            </p>
          )}
          {visible.map((machine) => {
            const online = machine.runtimes.filter(
              (r) => r.status === "online",
            ).length;
            const shown = isOpen(machine);
            const selected = machine.runtimes.some((r) => r.id === id);
            return (
              <section className="runtime-machine" key={machine.key}>
                <button
                  className="machine-toggle"
                  aria-expanded={shown}
                  data-selected={selected}
                  onClick={() => save({ ...open, [machine.key]: !shown })}
                >
                  <Icon name={shown ? "down" : "right"} size={16} />
                  <Icon name="runtime" size={19} />
                  <strong title={machine.name}>{machine.name}</strong>
                  <span data-online={online > 0}>
                    {translate("{0}/{1} 在线", [
                      online,
                      machine.runtimes.length,
                    ])}
                  </span>
                </button>
                {shown &&
                  machine.runtimes.map((r) => (
                    <button
                      className={`runtime-row ${id === r.id ? "active" : ""}`}
                      key={r.id}
                      aria-current={id === r.id ? "page" : undefined}
                      onClick={() => ctx.go(`/runtimes/${r.id}`)}
                    >
                      <RuntimeProviderIcon provider={r.provider} small />
                      <span className="runtime-name">
                        {r.custom_name || r.name}
                        <small>{r.provider}</small>
                      </span>
                      <span className="agent-state" data-state={r.status}>
                        {statusText[r.status] || r.status}
                      </span>
                    </button>
                  ))}
              </section>
            );
          })}
        </div>
      </aside>
      <main
        id="main-content"
        className={
          tab === "files" || tab === "files-access"
            ? "runtime-file-main"
            : undefined
        }
      >
        {runtime && (tab === "files" || tab === "files-access") ? (
          <FileExplorer
            key={`${ctx.user.id}:${ctx.workspace.id}:${runtime.id}`}
            ctx={ctx}
            runtimeID={runtime.id}
            standalone
            onClose={() => ctx.go(`/runtimes/${runtime.id}`)}
          />
        ) : runtime ? (
          <section className="live-module-page runtime-page page-pad">
            <header className="page-heading">
              <RuntimeProviderIcon provider={runtime.provider} />
              <h1>{runtime.custom_name || runtime.name}</h1>
              <Badge tone={runtime.status === "online" ? "green" : "gray"}>
                {runtime.status === "online"
                  ? translate("在线")
                  : translate("离线")}
              </Badge>
            </header>
            <div className="runtime-file-actions">
              <Button
                primary
                icon="folder"
                onClick={() => ctx.go(`/runtimes/${runtime.id}/files`)}
              >
                {translate("浏览电脑文件")}
              </Button>
            </div>
            {tab !== "files-access" && (
              <>
                <div className="live-detail-grid">
                  <Card title={translate("运行时信息")} icon="runtime">
                    <dl className="detail-pairs">
                      <dt>{translate("提供商")}</dt>
                      <dd>{runtime.provider}</dd>
                      <dt>{translate("设备")}</dt>
                      <dd>{runtime.device_info || translate("未上报")}</dd>
                      <dt>{translate("最近在线")}</dt>
                      <dd>
                        {dateLabel(runtime.last_seen_at, true) ||
                          translate("未上报")}
                      </dd>
                      <dt>{translate("模式")}</dt>
                      <dd>{runtime.runtime_mode || "local"}</dd>
                    </dl>
                  </Card>
                  <Card title={translate("关联智能体")} icon="bot">
                    {ctx.agents
                      .filter((a) => a.runtime_id === runtime.id)
                      .map((a) => (
                        <button
                          className="context-card"
                          key={a.id}
                          onClick={() => ctx.go(`/agents/${a.id}`)}
                        >
                          <AgentAvatar agent={a} size="small" />
                          <strong>{a.name}</strong>
                          <Badge>{statusText[a.status] || a.status}</Badge>
                        </button>
                      ))}
                  </Card>
                </div>
                <Statistics ctx={ctx} runtime={runtime.id} />
              </>
            )}
          </section>
        ) : (
          <Empty
            title={translate("选择一个运行时")}
            subtitle={translate("查看真实设备状态、用量和关联智能体。")}
            icon="runtime"
          />
        )}
      </main>
    </>
  );
}
interface Usage {
  date?: string;
  agent_id?: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  task_count: number;
}
const totalTokens = (row: Usage) =>
  (row.input_tokens || 0) +
  (row.output_tokens || 0) +
  (row.cache_read_tokens || 0) +
  (row.cache_write_tokens || 0);
function Statistics({
  ctx,
  runtime,
  filters,
}: {
  ctx: AppContext;
  runtime?: string;
  filters?: UsageFilterMemory;
}) {
  const initial = filters?.current;
  const [tokenUnit, setTokenUnit] = useState<TokenUnit>(
    initial?.tokenUnit ?? "auto",
  );
  const [preset, setPreset] = useState(initial?.preset ?? "30"),
    [period, setPeriod] = useState(initial?.period ?? "auto"),
    [search, setSearch] = useState(initial?.search ?? "");
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [today, setToday] = useState(() => calendarDate(new Date(), timezone));
  useEffect(() => {
    const timer = setInterval(
      () => setToday(calendarDate(new Date(), timezone)),
      30_000,
    );
    return () => clearInterval(timer);
  }, [timezone]);
  const [customStart, setCustomStart] = useState(
    () => initial?.customStart ?? shiftDate(today, -29),
  );
  const [customEnd, setCustomEnd] = useState(initial?.customEnd ?? today);
  useEffect(() => {
    if (filters)
      filters.current = {
        tokenUnit,
        preset,
        period,
        search,
        customStart,
        customEnd,
      };
  }, [filters, tokenUnit, preset, period, search, customStart, customEnd]);
  const range = usageRange(preset, today, customStart, customEnd);
  const hourlyEnd = range && range.days > 1 ? range.end : undefined;
  const requestedPeriod =
    period === "auto" ? (range?.days === 1 ? "hour" : "day") : period;
  const hourlyRequested = !!range && requestedPeriod === "hour";
  const hourly = useRemote<HourlyAvailability | null>(
    hourlyRequested
      ? hourlyEndpoint(range!.start, timezone, runtime, hourlyEnd)
      : null,
    ctx,
    null,
    (signal) =>
      readHourlyAvailability(
        (path) => api(path, ctx.workspace.id, { signal }),
        range!.start,
        timezone,
        runtime,
        hourlyEnd,
      ),
  );
  const hourlyUnavailable = hourlyRequested && hourly.data?.supported === false;
  const hourlyEnabled = hourlyRequested && !hourlyUnavailable;
  const trendPeriod = hourlyUnavailable ? "day" : requestedPeriod;
  const hourlyReport = hourly.data?.supported ? hourly.data.report : null;
  const days = String(range?.days || 0);
  const { daily: dailyEndpoint, ranking: rankingEndpoint } = usageEndpoints(
    range,
    today,
    timezone,
    runtime,
  );
  const query = useRemote<{ daily: Usage[]; ranking: Usage[] }>(
    range ? dailyEndpoint + "#" + rankingEndpoint + "#" + range.end : null,
    ctx,
    { daily: [], ranking: [] },
    async (signal) => {
      const [daily, ranking] = await Promise.all([
        api<Usage[]>(dailyEndpoint, ctx.workspace.id, { signal }),
        rankingEndpoint
          ? api<Usage[]>(rankingEndpoint, ctx.workspace.id, { signal })
          : Promise.resolve([]),
      ]);
      return { daily: range ? filterUsage(daily, range) : [], ranking };
    },
  );
  const daily = { ...query, data: query.data.daily },
    ranking = { ...query, data: query.data.ranking };
  const history = useQueryHistory(
    ctx.user.id,
    ctx.workspace.id,
    ctx.management.client.context,
  );
  useEffect(() => {
    if (!range || query.loading || query.error) return;
    const fields = [
      "input_tokens",
      "output_tokens",
      "cache_read_tokens",
      "cache_write_tokens",
      "task_count",
    ] as const;
    const numeric = (rows: Usage[]) =>
      rows.map((row) =>
        Object.fromEntries([
          ...["date", "agent_id"]
            .filter((k) => typeof row[k as keyof Usage] === "string")
            .map((k) => [k, row[k as keyof Usage]]),
          ...fields.map((k) => [k, Number.isFinite(row[k]) ? row[k] : null]),
        ]),
      );
    const totals = Object.fromEntries(
      fields.map((k) => [
        k,
        query.data.daily.reduce((a, r) => a + (r[k] || 0), 0),
      ]),
    );
    history.save({
      kind: "tokens",
      params: {
        days,
        start: range.start,
        end: range.end,
        timezone,
        runtime: runtime || "workspace",
        through: range.end,
      },
      numbers: {
        ...totals,
        total: query.data.daily.reduce((a, r) => a + totalTokens(r), 0),
      },
      detail: {
        daily: numeric(query.data.daily),
        ranking: numeric(query.data.ranking),
      },
    });
  }, [
    query.data,
    query.loading,
    query.error,
    days,
    range?.start,
    range?.end,
    timezone,
    runtime,
    history.save,
  ]);
  useEffect(() => {
    if (!hourlyEnabled || hourly.loading || hourly.error || !hourlyReport)
      return;
    const totals = Object.fromEntries(
      [
        "input_tokens",
        "output_tokens",
        "cache_read_tokens",
        "cache_write_tokens",
      ].map((field) => [
        field,
        hourlyReport!.hours.reduce(
          (sum, row) => sum + Number(row[field as keyof typeof row] || 0),
          0,
        ),
      ]),
    );
    history.save({
      kind: "tokens",
      params: {
        start: hourlyReport.date,
        end: hourlyReport.end || hourlyReport.date,
        through: hourlyReport.end || hourlyReport.date,
        timezone,
        runtime: runtime || "workspace",
        granularity: "hour",
        scope: hourlyReport.end ? "所选日期的小时分布" : "单日小时用量",
      },
      numbers: {
        ...totals,
        total: hourlyPoints(hourlyReport).reduce((sum, [, n]) => sum + n, 0),
      },
      detail: {
        hours: hourlyReport.hours,
      },
    });
  }, [
    hourlyEnabled,
    hourly.loading,
    hourly.error,
    hourlyReport,
    timezone,
    runtime,
    history.save,
  ]);
  const sum = (key: keyof Usage) =>
      daily.data.reduce((s, r) => s + Number(r[key] || 0), 0),
    points = hourlyEnabled
      ? hourlyReport
        ? hourlyPoints(hourlyReport)
        : []
      : range
        ? usagePoints(daily.data, range, trendPeriod)
        : [],
    byAgent = new Map<string, Usage>();
  for (const r of ranking.data) {
    const key = r.agent_id || "";
    const old = byAgent.get(key) || {
      agent_id: key,
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      task_count: 0,
    };
    for (const field of [
      "input_tokens",
      "output_tokens",
      "cache_read_tokens",
      "cache_write_tokens",
      "task_count",
    ] as const)
      old[field] += r[field] || 0;
    byAgent.set(key, old);
  }
  const rows = [...byAgent.values()]
    .sort((a, b) => totalTokens(b) - totalTokens(a))
    .filter((r) =>
      (ctx.agents.find((a) => a.id === r.agent_id)?.name || r.agent_id || "")
        .toLowerCase()
        .includes(search.toLowerCase()),
    );
  function exportCSV(kind: "daily" | "ranking" | "hourly" = "daily") {
    const quote = (v: unknown) =>
      `"${String(v ?? "")
        .replace(/^(\s*[=+@\-\t\r])/, "'$1")
        .replaceAll('"', '""')}"`;
    const records =
      kind === "hourly"
        ? [
            [
              translate("小时"),
              translate("输入 Tokens"),
              translate("输出 Tokens"),
              translate("缓存读取 Tokens"),
              translate("缓存写入 Tokens"),
              translate("总 Tokens"),
            ],
            ...(hourlyReport ? hourlyRecords(hourlyReport) : []),
          ]
        : kind === "ranking"
          ? [
              [
                translate("智能体"),
                translate("输入 Tokens"),
                translate("输出 Tokens"),
                translate("缓存读取 Tokens"),
                translate("缓存写入 Tokens"),
                translate("总 Tokens"),
              ],
              ...rows.map((row) => [
                ctx.agents.find((agent) => agent.id === row.agent_id)?.name ||
                  row.agent_id,
                row.input_tokens,
                row.output_tokens,
                row.cache_read_tokens,
                row.cache_write_tokens,
                totalTokens(row),
              ]),
            ]
          : [
              [
                translate("日期"),
                translate("输入 Tokens"),
                translate("输出 Tokens"),
                translate("缓存读取 Tokens"),
                translate("缓存写入 Tokens"),
                translate("总 Tokens"),
              ],
              ...(range ? dailyUsageRecords(daily.data, range) : []),
            ];
    const blob = new Blob(
      ["\ufeff" + records.map((r) => r.map(quote).join(",")).join("\r\n")],
      { type: "text/csv;charset=utf-8" },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `agent-chat-${kind}-usage-${range?.start}_${range?.end}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <section
      className={`statistics-page ${runtime ? "" : "live-module-page page-pad"}`}
    >
      <header className="page-heading">
        <h1>{runtime ? translate("运行时用量") : translate("Token 用量")}</h1>
        <div className="grow" />
        <label className="inline-select">
          {translate("数值单位")}
          <select
            aria-label={translate("Token 数值单位")}
            value={tokenUnit}
            onChange={(e) => setTokenUnit(e.target.value as TokenUnit)}
          >
            <option value="auto">{translate("自动（K / M / B）")}</option>
            <option value="chinese">{translate("中文（万 / 亿）")}</option>
            <option value="exact">{translate("精确数值")}</option>
          </select>
        </label>
        <label className="inline-select">
          {translate("时间范围")}
          <select
            aria-label={translate("统计时间范围")}
            value={preset}
            onChange={(e) => setPreset(e.target.value)}
          >
            <option value="1">{translate("今天")}</option>
            <option value="yesterday">{translate("昨天")}</option>
            {["7", "14", "30", "90"].map((d) => (
              <option key={d} value={d}>
                {translate("近")}
                {d} {translate("天")}
              </option>
            ))}
            <option value="month">{translate("本月")}</option>
            <option value="last-month">{translate("上月")}</option>
            <option value="custom">{translate("自定义日期")}</option>
          </select>
        </label>
        <Button
          icon="refresh"
          onClick={() => {
            query.reload();
            hourly.reload();
          }}
          disabled={query.loading || hourly.loading || !range}
        >
          {translate("重新查询")}
        </Button>
        <Button
          icon="download"
          onClick={() => exportCSV()}
          disabled={
            !range ||
            daily.loading ||
            !!daily.error ||
            ranking.loading ||
            !!ranking.error
          }
        >
          {translate("导出每日 CSV")}
        </Button>
        {hourlyEnabled && (
          <Button
            icon="download"
            onClick={() => exportCSV("hourly")}
            disabled={hourly.loading || !!hourly.error || !hourlyReport}
          >
            {translate("导出小时 CSV")}
          </Button>
        )}
      </header>
      {preset === "custom" && (
        <div className="usage-date-controls">
          <label>
            {translate("开始日期")}
            <input
              type="date"
              aria-label={translate("开始日期")}
              min={shiftDate(today, -364)}
              max={customEnd && customEnd <= today ? customEnd : today}
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
            />
          </label>
          <span>—</span>
          <label>
            {translate("结束日期")}
            <input
              type="date"
              aria-label={translate("结束日期")}
              min={customStart || shiftDate(today, -364)}
              max={today}
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
            />
          </label>
        </div>
      )}
      {!range && (
        <p className="form-error" role="alert">
          {translate(
            "请选择有效日期范围：最近 365 天内，开始日期不晚于结束日期。",
          )}
        </p>
      )}
      <p className="token-unit-legend">
        {translate(
          "K = 千，M = 百万，B = 十亿；1 亿 = 100M。可切换精确数值核验。",
        )}
      </p>
      {range && (
        <State
          loading={daily.loading || ranking.loading}
          error={daily.error || ranking.error}
          retry={() => {
            query.reload();
          }}
        >
          <div className="usage-period">
            <Icon name="calendar" size={16} /> {range.start} — {range.end}
          </div>
          <div className="usage-live-metrics">
            {[
              [
                translate("总 Token 用量"),
                daily.data.reduce((s, r) => s + totalTokens(r), 0),
              ],
              [translate("输入 Token"), sum("input_tokens")],
              [translate("输出 Token"), sum("output_tokens")],
              [
                translate("日均 Token"),
                Math.round(
                  daily.data.reduce((s, r) => s + totalTokens(r), 0) /
                    Number(days),
                ),
              ],
            ].map(([label, value]) => (
              <Card key={String(label)}>
                <small>{label}</small>
                <strong>
                  <TokenCount value={Number(value)} unit={tokenUnit} />
                </strong>
                <span>
                  {tokenUnit === "auto" && getLocale() === "zh-CN"
                    ? formatTokenCount(Number(value), "chinese")
                    : "Tokens"}
                </span>
              </Card>
            ))}
          </div>
          <Card
            title={translate("用量趋势")}
            icon="chart"
            action={
              <div className="live-tabs">
                <button
                  className={trendPeriod === "hour" ? "active" : ""}
                  aria-pressed={trendPeriod === "hour"}
                  disabled={hourlyUnavailable}
                  onClick={() => setPeriod("hour")}
                >
                  {translate("按小时")}
                </button>
                <button
                  className={trendPeriod === "day" ? "active" : ""}
                  aria-pressed={trendPeriod === "day"}
                  onClick={() => setPeriod("day")}
                >
                  {translate("按日")}
                </button>
                <button
                  className={trendPeriod === "week" ? "active" : ""}
                  aria-pressed={trendPeriod === "week"}
                  onClick={() => setPeriod("week")}
                >
                  {translate("按周")}
                </button>
              </div>
            }
          >
            {hourlyUnavailable && (
              <p role="status" className="list-empty">
                {translate(
                  "当前服务暂不支持所选日期范围的小时统计，已显示按日统计。",
                )}
              </p>
            )}
            <State
              loading={hourlyEnabled && hourly.loading}
              error={hourlyEnabled ? hourly.error : ""}
              retry={hourly.reload}
            >
              <UsageTrend
                points={points}
                start={range.start}
                end={range.end}
                weekly={trendPeriod === "week"}
                hourly={hourlyEnabled}
                distribution={!!hourlyReport?.end}
              />
              {hourlyEnabled && (
                <small>
                  {hourlyReport?.end
                    ? translate("按 {0} 的 0–23 点汇总所选日期的用量。", [
                        timezone,
                      ])
                    : translate(
                        "按 {0} 的整点小时统计；总量包含输入、输出及缓存 Tokens。",
                        [timezone],
                      )}
                </small>
              )}
            </State>
            {!hourlyEnabled && !daily.data.length && (
              <p className="list-empty">
                {translate("该时间范围内暂无用量记录")}
              </p>
            )}
            <small>
              {translate("总量包含输入、输出、缓存读取与写入 Tokens；缓存读取")}{" "}
              {<TokenCount value={sum("cache_read_tokens")} unit={tokenUnit} />}
              {translate("，缓存写入")}{" "}
              {
                <TokenCount
                  value={sum("cache_write_tokens")}
                  unit={tokenUnit}
                />
              }
              {translate("。未推算提供商余额或费用。")}
            </small>
          </Card>
          <Card
            title={translate("智能体用量排行")}
            icon="bot"
            action={
              rankingEndpoint && (
                <Button icon="download" onClick={() => exportCSV("ranking")}>
                  {translate("导出排行 CSV")}
                </Button>
              )
            }
          >
            {rankingEndpoint ? (
              <>
                <SearchBox
                  value={search}
                  onChange={setSearch}
                  placeholder={translate("搜索智能体…")}
                />
                <div className="issue-table-scroll">
                  <table className="live-issue-table">
                    <thead>
                      <tr>
                        <th>{translate("智能体")}</th>
                        <th>{translate("输入")}</th>
                        <th>{translate("输出")}</th>
                        <th>{translate("缓存读取 / 写入")}</th>
                        <th>{translate("总 Tokens")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.agent_id}>
                          <td>
                            <button
                              onClick={() => ctx.go(`/agents/${r.agent_id}`)}
                            >
                              {ctx.agents.find((a) => a.id === r.agent_id)
                                ?.name ||
                                r.agent_id ||
                                translate("未知智能体")}
                            </button>
                          </td>
                          <td>
                            <TokenCount
                              value={r.input_tokens}
                              unit={tokenUnit}
                            />
                          </td>
                          <td>
                            <TokenCount
                              value={r.output_tokens}
                              unit={tokenUnit}
                            />
                          </td>
                          <td>
                            <TokenCount
                              value={r.cache_read_tokens}
                              unit={tokenUnit}
                            />{" "}
                            /{" "}
                            <TokenCount
                              value={r.cache_write_tokens}
                              unit={tokenUnit}
                            />
                          </td>
                          <td>
                            <TokenCount
                              value={totalTokens(r)}
                              unit={tokenUnit}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!rows.length && (
                    <p className="list-empty">{translate("暂无用量记录")}</p>
                  )}
                </div>
              </>
            ) : (
              <p className="list-empty">
                {translate(
                  "此日期范围的智能体排行暂不可用；上方趋势、总量及 CSV 均按所选日期统计。",
                )}
              </p>
            )}
          </Card>
        </State>
      )}
      <QueryHistory
        rows={history.rows}
        error={history.error}
        kind="tokens"
        tokenUnit={tokenUnit}
      />
    </section>
  );
}
