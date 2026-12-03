import { useState, type ReactNode } from "react";
import {
  Avatar,
  Button,
  Card,
  Empty,
  Icon,
  Modal,
  RobotIllustration,
  SearchBox,
} from "./ui";
import { t as translate, getLocale } from "./i18n.ts";
import { usePreference } from "./scoped-preference";
import { can } from "./management-client";
import {
  useManagementRead,
  State,
  WriteNotice,
  useWriteState,
  type ManagementUIContext,
} from "./management-issues";
import type {
  AgentProfile,
  AgentCreationForm,
  CreationConfiguration,
  Project,
} from "../contracts/management/index";
export type ManagementPageContext = Omit<ManagementUIContext, "management"> & {
  management: Omit<ManagementUIContext["management"], "projects"> & {
    agents: AgentProfile[];
    projects: Project[];
  };
  workspace: { id: string };
  go: (path: string) => void;
  refresh: () => Promise<void>;
};
export type AgentSlots = {
  avatar?: (agent: AgentProfile, size?: string) => ReactNode;
  actions?: (agent: AgentProfile, changed: () => void) => ReactNode;
  details?: (
    agent: AgentProfile,
    tab: string,
    changed: () => void,
  ) => ReactNode;
  groupChat?: () => void;
  tabs?: { key: string; label: string }[];
};
export function ConfigurationFields({
  form,
  values,
  onChange,
}: {
  form: AgentCreationForm;
  values: CreationConfiguration["values"];
  onChange: (values: CreationConfiguration["values"]) => void;
}) {
  return (
    <>
      {form.fields.map((field) => (
        <label key={field.key}>
          {translate(field.label)}
          {field.type === "select" ? (
            <select
              required={field.required}
              value={values[field.key] ?? field.defaultValue}
              onChange={(e) =>
                onChange({ ...values, [field.key]: e.target.value })
              }
            >
              {field.required && <option value="">—</option>}
              {field.options?.map((o) => (
                <option key={o.value} value={o.value}>
                  {translate(o.label)}
                </option>
              ))}
            </select>
          ) : (
            <input
              type={field.type}
              required={field.required}
              min={field.min}
              max={field.max}
              value={values[field.key] ?? field.defaultValue}
              onChange={(e) =>
                onChange({
                  ...values,
                  [field.key]:
                    field.type === "number"
                      ? Number(e.target.value)
                      : e.target.value,
                })
              }
            />
          )}
        </label>
      ))}
    </>
  );
}
function AgentProfileForm({
  ctx,
  agent,
  onClose,
  onSaved,
}: {
  ctx: ManagementPageContext;
  agent?: AgentProfile;
  onClose: () => void;
  onSaved: (agent: AgentProfile) => void;
}) {
  const [name, setName] = useState(agent?.name || ""),
    [description, setDescription] = useState(agent?.description || ""),
    [instructions, setInstructions] = useState(agent?.instructions || "");
  const form = useManagementRead<AgentCreationForm>(
    ctx,
    ["agent-creation-form", !!agent],
    { id: "", fields: [] },
    (signal) =>
      agent || !can(ctx.management.capabilities, "agents.creationForm")
        ? Promise.resolve({ id: "", fields: [] })
        : ctx.management.client.creationForm(signal),
  );
  const [values, setValues] = useState<CreationConfiguration["values"]>({});
  const writes = useWriteState();
  const [suppress, setSuppress] = useState(true);
  return (
    <Modal
      title={agent ? translate("编辑智能体") : translate("新建智能体")}
      onClose={onClose}
      wide
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void writes.run(async () => {
            const profile = {
              name,
              description,
              ...(agent?.instructionsEditable !== false &&
              can(
                ctx.management.capabilities,
                agent
                  ? "agents.instructions.update"
                  : "agents.instructions.create",
              )
                ? {
                    instructions,
                    ...(agent?.instructionsVersion
                      ? { instructionsVersion: agent.instructionsVersion }
                      : {}),
                  }
                : {}),
            };
            const result = agent
              ? await ctx.management.client.updateAgent(
                  agent.id,
                  profile,
                  suppress ? "management_only" : "allow_execution",
                )
              : await ctx.management.client.createAgent(
                  profile,
                  form.data.id
                    ? {
                        formId: form.data.id,
                        values: Object.fromEntries(
                          form.data.fields.map((f) => [
                            f.key,
                            values[f.key] ?? f.defaultValue,
                          ]),
                        ),
                      }
                    : undefined,
                  suppress ? "management_only" : "allow_execution",
                );
            onSaved(result.value);
          });
        }}
      >
        <div className="form-grid">
          <label>
            {translate("名称")}
            <input
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="full-width">
            {translate("简介")}
            <input
              maxLength={255}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <label className="full-width">
            {translate("角色指令")}
            <textarea
              readOnly={
                agent?.instructionsEditable === false ||
                !can(
                  ctx.management.capabilities,
                  agent
                    ? "agents.instructions.update"
                    : "agents.instructions.create",
                )
              }
              rows={7}
              maxLength={100000}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
            />
            {agent?.instructionsEditable === false && (
              <small>{translate(agent.instructionsReadReason || "")}</small>
            )}
            {agent &&
              can(
                ctx.management.capabilities,
                "agents.instructions.separateSave",
              ) && <small>{translate("资料与指令需要分别保存。")}</small>}
          </label>
          {!agent && (
            <State
              loading={form.loading}
              error={form.error}
              retry={form.reload}
            >
              <ConfigurationFields
                form={form.data}
                values={values}
                onChange={setValues}
              />
            </State>
          )}
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={suppress}
            onChange={(e) => setSuppress(e.target.checked)}
          />
          {translate("保存本次修改但不启动 Agent")}
        </label>
        {suppress &&
          !can(ctx.management.capabilities, "agents.preventExecution") && (
            <p>
              {translate(
                ctx.management.capabilities["agents.preventExecution"]
                  ?.reason || "",
              )}
            </p>
          )}
        {!suppress && (
          <p>{translate("允许后端原生执行和唤醒；保存不代表执行完成。")}</p>
        )}
        <WriteNotice
          {...writes}
          refresh={() => {
            form.reload();
            void ctx.refresh().catch((e) => ctx.notify(e.message));
            ctx.notify(translate("刷新记录核对"));
          }}
        />
        <div className="modal-actions">
          <Button onClick={onClose}>{translate("取消")}</Button>
          <Button
            primary
            type="submit"
            disabled={
              !can(
                ctx.management.capabilities,
                agent ? "agents.update" : "agents.create",
              ) ||
              writes.busy ||
              writes.unknown ||
              (suppress &&
                !can(ctx.management.capabilities, "agents.preventExecution")) ||
              (!agent && (form.loading || !!form.error))
            }
          >
            {translate("保存智能体")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
export function AgentsModule({
  ctx,
  id,
  config,
  slots = {},
}: {
  ctx: ManagementPageContext;
  id?: string;
  config: boolean;
  slots?: AgentSlots;
}) {
  const [search, setSearch] = useState(""),
    [edit, setEdit] = useState(false),
    [creating, setCreating] = useState(false),
    [tab, setTab] = useState("overview");
  const [favoriteAgents, setFavoriteAgents] = usePreference<string[]>(
    ctx,
    "agent-favorites",
    [],
  );
  const [agentGroups, setAgentGroups] = usePreference<Record<string, string[]>>(
    ctx,
    "agent-groups",
    {},
  );
  const [view, setView] = useState("all"),
    [managingGroups, setManagingGroups] = useState(false),
    [groupName, setGroupName] = useState(""),
    [groupMembers, setGroupMembers] = useState<string[]>([]);
  const letter = (name: string) =>
    /^[a-z]/i.test(name) ? name[0].toUpperCase() : "#";
  const detail = useManagementRead<AgentProfile | null>(
    ctx,
    ["agent", id],
    null,
    (signal) =>
      id ? ctx.management.client.agent(id, signal) : Promise.resolve(null),
  );
  const selected =
    detail.data || ctx.management.agents.find((a) => a.id === id);
  const avatar = (agent: AgentProfile, size?: string) =>
    slots.avatar?.(agent, size) || <Avatar name={agent.name} size={size} />;
  const changed = () => {
    detail.reload();
    void ctx.refresh().catch((e) => ctx.notify(e.message));
  };
  return (
    <>
      <aside className="secondary agent-sidebar">
        <div className="sidebar-heading">
          <h1>{translate("智能体")}</h1>
          {can(ctx.management.capabilities, "agents.create") && (
            <Button primary icon="plus" onClick={() => setCreating(true)}>
              {translate("新建智能体")}
            </Button>
          )}
        </div>
        <div className="sidebar-search">
          <SearchBox
            value={search}
            onChange={setSearch}
            placeholder={translate("搜索智能体名称、描述…")}
          />
        </div>
        <div className="agent-mobile-shortcuts">
          {slots.groupChat && (
            <button onClick={slots.groupChat}>
              <Icon name="users" />
              {translate("群聊")}
              <Icon name="right" />
            </button>
          )}
          <button onClick={() => setManagingGroups(true)}>
            <Icon name="folder" />
            {translate("智能体分组")}
            <Icon name="right" />
          </button>
          <button
            onClick={() => setView(view === "favorites" ? "all" : "favorites")}
          >
            <Icon name="pin" />
            {view === "favorites"
              ? translate("全部智能体")
              : translate("常用智能体")}
            <Icon name="right" />
          </button>
          {Object.keys(agentGroups).length > 0 && (
            <select
              aria-label={translate("按智能体分组筛选")}
              value={view}
              onChange={(e) => setView(e.target.value)}
            >
              <option value="all">{translate("全部智能体")}</option>
              <option value="favorites">{translate("常用智能体")}</option>
              {Object.keys(agentGroups).map((name) => (
                <option key={name} value={`group:${name}`}>
                  {name}
                </option>
              ))}
            </select>
          )}
        </div>
        <nav
          className="agent-letter-index"
          aria-label={translate("名称索引（中文按拼音排序，归入 #）")}
        >
          {[
            ...new Set(
              ctx.management.agents
                .filter((a) => !a.archivedAt)
                .map((a) => letter(a.name)),
            ),
          ]
            .sort()
            .map((l) => (
              <button
                key={l}
                onClick={() =>
                  document
                    .getElementById(`agent-index-${l}`)
                    ?.scrollIntoView({ block: "nearest" })
                }
              >
                {l}
              </button>
            ))}
        </nav>
        <div className="sidebar-scroll agent-groups">
          <details open>
            <summary>
              {translate("智能体（")}
              {ctx.management.agents.filter((a) => !a.archivedAt).length}）
            </summary>
            {ctx.management.agents
              .filter(
                (a) =>
                  !a.archivedAt &&
                  (view === "all" ||
                    (view === "favorites"
                      ? favoriteAgents.includes(a.id)
                      : agentGroups[view.slice(6)]?.includes(a.id))) &&
                  `${a.name} ${a.description}`
                    .toLowerCase()
                    .includes(search.toLowerCase()),
              )
              .sort((a, b) => a.name.localeCompare(b.name, getLocale()))
              .map((a, index, all) => (
                <div
                  id={
                    all.findIndex(
                      (item) => letter(item.name) === letter(a.name),
                    ) === index
                      ? `agent-index-${letter(a.name)}`
                      : undefined
                  }
                  className={`agent-list-row ${id === a.id ? "active" : ""}`}
                  key={a.id}
                >
                  <button
                    className="agent-select"
                    onClick={() => {
                      setTab("overview");
                      ctx.go(`/agents/${encodeURIComponent(a.id)}`);
                    }}
                  >
                    {avatar(a)}
                    <div className="row-text">
                      <strong>{a.name}</strong>
                      <span>{a.description || translate("尚未填写描述")}</span>
                    </div>
                    <span className="online">{a.status}</span>
                  </button>
                  <button
                    className="agent-favorite"
                    aria-label={`${favoriteAgents.includes(a.id) ? translate("取消常用") : translate("设为常用")}${a.name}`}
                    aria-pressed={favoriteAgents.includes(a.id)}
                    onClick={() =>
                      setFavoriteAgents(
                        favoriteAgents.includes(a.id)
                          ? favoriteAgents.filter((id) => id !== a.id)
                          : [...favoriteAgents, a.id],
                      )
                    }
                  >
                    <Icon name="pin" size={16} />
                  </button>
                </div>
              ))}
            {!ctx.management.agents.some(
              (a) =>
                !a.archivedAt &&
                (view === "all" ||
                  (view === "favorites"
                    ? favoriteAgents.includes(a.id)
                    : agentGroups[view.slice(6)]?.includes(a.id))),
            ) && <p className="list-empty">{translate("此分组暂无智能体")}</p>}
          </details>
          {ctx.management.agents.some((a) => a.archivedAt) && (
            <details>
              <summary>{translate("已归档")}</summary>
              {ctx.management.agents
                .filter((a) => a.archivedAt)
                .map((a) => (
                  <button
                    className="picker-row"
                    key={a.id}
                    onClick={() =>
                      ctx.go(`/agents/${encodeURIComponent(a.id)}`)
                    }
                  >
                    {avatar(a)}
                    <strong>{a.name}</strong>
                  </button>
                ))}
            </details>
          )}
        </div>
      </aside>
      {managingGroups && (
        <Modal
          title={translate("智能体分组（本应用偏好）")}
          onClose={() => setManagingGroups(false)}
        >
          <label className="field-label">
            {translate("分组名称")}
            <input
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
            />
          </label>
          {ctx.management.agents
            .filter((a) => !a.archivedAt)
            .map((a) => (
              <label className="agent-group-choice" key={a.id}>
                <input
                  type="checkbox"
                  checked={groupMembers.includes(a.id)}
                  onChange={(e) =>
                    setGroupMembers(
                      e.target.checked
                        ? [...groupMembers, a.id]
                        : groupMembers.filter((id) => id !== a.id),
                    )
                  }
                />
                {avatar(a, "small")}
                {a.name}
              </label>
            ))}
          <Button
            primary
            disabled={!groupName.trim()}
            onClick={() => {
              setAgentGroups({
                ...agentGroups,
                [groupName.trim()]: groupMembers,
              });
              setView(`group:${groupName.trim()}`);
              setGroupName("");
              setGroupMembers([]);
              setManagingGroups(false);
            }}
          >
            {translate("保存分组")}
          </Button>
          {Object.entries(agentGroups).map(([name, ids]) => (
            <div className="agent-group-manage" key={name}>
              <button
                onClick={() => {
                  setGroupName(name);
                  setGroupMembers(ids);
                }}
              >
                {name}（{ids.length}
                {translate("）· 编辑")}
              </button>
              <Button
                onClick={() => {
                  const next = { ...agentGroups };
                  delete next[name];
                  setAgentGroups(next);
                  if (view === `group:${name}`) setView("all");
                }}
              >
                {translate("删除")}
              </Button>
            </div>
          ))}
        </Modal>
      )}
      <main id="main-content">
        {!id ? (
          <section className="agent-welcome">
            <RobotIllustration />
            <h1>{translate("选择一个智能体查看详情")}</h1>
            <p>
              {translate(
                "管理你的 AI 智能体，开始对话、配置能力和查看真实执行记录。",
              )}
            </p>
            {can(ctx.management.capabilities, "agents.create") && (
              <Button primary icon="plus" onClick={() => setCreating(true)}>
                {translate("新建智能体")}
              </Button>
            )}
          </section>
        ) : (
          <State
            preserveChildren
            loading={detail.loading}
            error={detail.error}
            retry={detail.reload}
          >
            {selected ? (
              <section className="live-module-page page-pad">
                <header className="page-heading">
                  {avatar(selected, "large")}
                  <div className="grow">
                    <h1>{selected.name}</h1>
                    <p>{selected.description}</p>
                  </div>
                  {can(ctx.management.capabilities, "agents.update") && (
                    <Button icon="edit" onClick={() => setEdit(true)}>
                      {translate("编辑")}
                    </Button>
                  )}
                  {slots.actions?.(selected, changed)}
                </header>
                <div className="live-tabs">
                  {[
                    ["overview", translate("概览")],
                    ...(slots.tabs || []).map((tab) => [
                      tab.key,
                      translate(tab.label),
                    ]),
                  ].map(([key, label]) => (
                    <button
                      key={key}
                      className={
                        (config ? "config" : tab) === key ? "active" : ""
                      }
                      onClick={() => {
                        setTab(key);
                        ctx.go(
                          `/agents/${encodeURIComponent(id)}${key === "config" ? "/config" : ""}`,
                        );
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {(config ? "config" : tab) === "activity" ? (
                  slots.details?.(selected, "activity", changed)
                ) : (
                  <div className="live-detail-grid">
                    <Card title={translate("基本信息")} icon="bot">
                      <dl className="detail-pairs">
                        <dt>{translate("名称")}</dt>
                        <dd>{selected.name}</dd>
                        <dt>{translate("状态")}</dt>
                        <dd>
                          {selected.archivedAt
                            ? translate("已归档")
                            : selected.status}
                        </dd>
                      </dl>
                    </Card>
                    <Card title={translate("角色与指令")} icon="file">
                      <div className="instructions-text">
                        {selected.instructions === null
                          ? translate(selected.instructionsReadReason || "")
                          : selected.instructions ||
                            translate("尚未配置角色指令")}
                      </div>
                    </Card>
                    {slots.details?.(selected, "config", changed)}
                    <Card title={translate("关联项目")} icon="folder">
                      {ctx.management.projects.length ? (
                        ctx.management.projects.map((p) => (
                          <button
                            className="context-card"
                            key={p.id}
                            onClick={() =>
                              ctx.go(
                                `/workspace/projects/${encodeURIComponent(p.id)}`,
                              )
                            }
                          >
                            <Avatar icon="folder" color="peach" size="small" />
                            <span>
                              <strong>{p.title}</strong>
                            </span>
                            <Icon name="right" />
                          </button>
                        ))
                      ) : (
                        <p>{translate("工作区尚无项目")}</p>
                      )}
                    </Card>
                  </div>
                )}
              </section>
            ) : (
              <Empty title={translate("智能体不存在或无权访问")} />
            )}
          </State>
        )}
      </main>
      {(edit || creating) && (
        <AgentProfileForm
          ctx={ctx}
          agent={creating ? undefined : selected}
          onClose={() => {
            setEdit(false);
            setCreating(false);
          }}
          onSaved={(a) => {
            setEdit(false);
            setCreating(false);
            ctx.go(`/agents/${encodeURIComponent(a.id)}`);
            changed();
          }}
        />
      )}
    </>
  );
}
