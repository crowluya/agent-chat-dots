import { useState } from "react";
import type { AppContext } from "./live";
import type {
  AgentProfile,
  CreationConfiguration,
  AgentCreationForm,
} from "../contracts/management/index";
import { multicaClient, type BindingItem } from "./multica-client";
import { can } from "./management-client";
import {
  useManagementRead,
  State,
  WriteNotice,
  useWriteState,
} from "./management-issues";
import { ConfigurationFields } from "./management-agents";
import { Badge, Button, Card, Icon, Modal } from "./ui";
import { t as translate } from "./i18n.ts";
import { dateLabel, statusText } from "./api";
export function MulticaAgentActions({
  ctx,
  agent,
  changed,
}: {
  ctx: AppContext;
  agent: AgentProfile;
  changed: () => void;
}) {
  const client = multicaClient(ctx.management.client.context),
    writes = useWriteState();
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      {can(ctx.management.capabilities, "extensions.chat") &&
        !agent.archivedAt && (
          <Button
            primary
            icon="chat"
            disabled={writes.busy || writes.unknown}
            onClick={() =>
              void writes.run(async () => {
                const result = await client.startChat(agent.id, agent.name);
                ctx.go(`/chat/direct/${result.value.id}`);
              })
            }
          >
            {translate("发起单聊")}
          </Button>
        )}
      {can(ctx.management.capabilities, "extensions.agentLifecycle") && (
        <Button
          icon="archive"
          disabled={writes.busy || writes.unknown}
          onClick={() =>
            agent.archivedAt
              ? void writes.run(async () => {
                  await client.lifecycle(agent.id, "restore");
                  changed();
                })
              : setConfirm(true)
          }
        >
          {agent.archivedAt ? translate("恢复智能体") : translate("归档智能体")}
        </Button>
      )}
      {!confirm && <WriteNotice {...writes} refresh={changed} />}
      {confirm && (
        <Modal
          title={translate("归档智能体")}
          onClose={() => setConfirm(false)}
        >
          <p>
            {translate(
              "归档后无法继续发起新任务；此智能体的执行可能受到影响，历史仍保留。",
            )}
          </p>
          <WriteNotice {...writes} refresh={changed} />
          <Button
            primary
            disabled={writes.busy || writes.unknown}
            onClick={() =>
              void writes.run(async () => {
                await client.lifecycle(agent.id, "archive");
                setConfirm(false);
                changed();
              })
            }
          >
            {translate("确认归档")}
          </Button>
        </Modal>
      )}
    </>
  );
}
export function MulticaAgentDetails({
  ctx,
  agent,
  tab,
  changed,
}: {
  ctx: AppContext;
  agent: AgentProfile;
  tab: string;
  changed: () => void;
}) {
  const client = multicaClient(ctx.management.client.context);
  const tasks = useManagementRead(
    ctx,
    ["agent-tasks", agent.id, tab],
    [] as { id: string; status: string; created_at: string; error?: string }[],
    (s) =>
      tab === "activity" &&
      can(ctx.management.capabilities, "extensions.execution")
        ? client.tasks(agent.id, s)
        : Promise.resolve([]),
  );
  const configuration = useManagementRead<CreationConfiguration | null>(
    ctx,
    ["agent-configuration", agent.id],
    null,
    (s) =>
      can(ctx.management.capabilities, "extensions.agentConfiguration")
        ? client.configuration(agent.id, s)
        : Promise.resolve(null),
  );
  const [edit, setEdit] = useState(false);
  const raw = ctx.agents.find((a) => a.id === agent.id);
  return tab === "activity" ? (
    <Card title={translate("执行记录")} icon="clock">
      <State loading={tasks.loading} error={tasks.error} retry={tasks.reload}>
        {tasks.data.length ? (
          tasks.data.slice(0, 50).map((task) => (
            <div className="record-row" key={task.id}>
              <Badge tone={task.status === "failed" ? "red" : "blue"}>
                {statusText[task.status] || task.status}
              </Badge>
              <code>{task.id.slice(0, 8)}</code>
              <small>{dateLabel(task.created_at, true)}</small>
              {task.error && <p>{task.error}</p>}
            </div>
          ))
        ) : (
          <p>{translate("暂无执行记录")}</p>
        )}
      </State>
    </Card>
  ) : (
    <>
      {can(ctx.management.capabilities, "extensions.agentConfiguration") && (
        <Card
          title={translate("配置与能力")}
          icon="bot"
          action={
            <Button icon="edit" onClick={() => setEdit(true)}>
              {translate("编辑")}
            </Button>
          }
        >
          <State
            loading={configuration.loading}
            error={configuration.error}
            retry={configuration.reload}
          >
            <dl className="detail-pairs">
              <dt>{translate("运行时")}</dt>
              <dd>
                {ctx.runtimes.find((r) => r.id === raw?.runtime_id)?.name ||
                  translate("未绑定")}
              </dd>
              <dt>{translate("模型")}</dt>
              <dd>{raw?.model || translate("使用运行时默认模型")}</dd>
              <dt>{translate("并发任务")}</dt>
              <dd>{raw?.max_concurrent_tasks ?? "—"}</dd>
              <dt>{translate("调用范围")}</dt>
              <dd>
                {raw?.permission_mode === "private"
                  ? translate("仅拥有者")
                  : translate("指定成员 / 工作区")}
              </dd>
            </dl>
          </State>
        </Card>
      )}
      {can(ctx.management.capabilities, "extensions.agentBindings") && (
        <AgentBindings ctx={ctx} agent={agent} />
      )}
      {edit && configuration.data && (
        <ConfigurationEditor
          ctx={ctx}
          agent={agent}
          initial={configuration.data}
          onClose={() => setEdit(false)}
          onSaved={() => {
            setEdit(false);
            configuration.reload();
            changed();
          }}
        />
      )}
    </>
  );
}
function ConfigurationEditor({
  ctx,
  agent,
  initial,
  onClose,
  onSaved,
}: {
  ctx: AppContext;
  agent: AgentProfile;
  initial: CreationConfiguration;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [values, setValues] = useState(initial.values),
    [checked, setChecked] = useState<CreationConfiguration | null>(null),
    writes = useWriteState();
  const form = useManagementRead<AgentCreationForm>(
    ctx,
    ["creation-form"],
    { id: "", fields: [] },
    (s) => ctx.management.client.creationForm(s),
  );
  return (
    <Modal title={translate("配置与能力")} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void writes.run(async () => {
            await multicaClient(
              ctx.management.client.context,
            ).updateConfiguration(agent.id, { formId: initial.formId, values });
            onSaved();
          });
        }}
      >
        <State loading={form.loading} error={form.error} retry={form.reload}>
          <div className="form-grid">
            <ConfigurationFields
              form={{
                ...form.data,
                fields: form.data.fields.filter(
                  (f) =>
                    f.key !== "permission" || agent.ownerId === ctx.user.id,
                ),
              }}
              values={values}
              onChange={setValues}
            />
          </div>
        </State>
        <WriteNotice
          {...writes}
          refresh={() =>
            void multicaClient(ctx.management.client.context)
              .configuration(agent.id)
              .then(setChecked)
              .catch((e) => ctx.notify(e.message))
          }
        />
        {checked && (
          <dl className="detail-pairs">
            {form.data.fields.map((f) => (
              <span key={f.key}>
                <dt>{translate(f.label)}</dt>
                <dd>{String(checked.values[f.key] ?? "—")}</dd>
              </span>
            ))}
          </dl>
        )}
        <Button
          primary
          type="submit"
          disabled={
            writes.busy || writes.unknown || form.loading || !!form.error
          }
        >
          {translate("保存智能体")}
        </Button>
      </form>
    </Modal>
  );
}
function AgentBindings({
  ctx,
  agent,
}: {
  ctx: AppContext;
  agent: AgentProfile;
}) {
  const [kind, setKind] = useState<"skills" | "mcp-servers">("skills");
  const client = multicaClient(ctx.management.client.context);
  const writes = useWriteState();
  const assigned = useManagementRead<BindingItem[]>(
    ctx,
    ["bindings", agent.id, kind],
    [],
    (s) => client.bindings(agent.id, kind, s),
  );
  const library = useManagementRead<BindingItem[]>(
    ctx,
    ["binding-library", kind],
    [],
    (s) => client.library(kind, s),
  );
  const busy = writes.busy || writes.unknown,
    error = writes.error;
  async function change(
    item: BindingItem,
    operation: "add" | "remove" | "toggle",
  ) {
    await writes.run(async () => {
      await client.changeBinding(
        agent.id,
        kind,
        operation,
        item.id,
        item.enabled === false,
      );
      assigned.reload();
    });
  }
  return (
    <Card title={translate("工具与能力")} icon="plug">
      <div className="live-tabs">
        <button
          className={kind === "skills" ? "active" : ""}
          onClick={() => setKind("skills")}
        >
          Skills
        </button>
        <button
          className={kind === "mcp-servers" ? "active" : ""}
          onClick={() => setKind("mcp-servers")}
        >
          MCP
        </button>
      </div>
      <State
        loading={assigned.loading || library.loading}
        error={assigned.error || library.error}
        retry={() => {
          assigned.reload();
          library.reload();
        }}
      >
        {assigned.data.map((item) => (
          <div className="binding-row" key={item.id}>
            <Icon name={kind === "skills" ? "layers" : "box"} />
            <strong>{item.name}</strong>
            <button disabled={busy} onClick={() => void change(item, "toggle")}>
              {item.enabled === false ? translate("启用") : translate("已启用")}
            </button>
            <button disabled={busy} onClick={() => void change(item, "remove")}>
              {translate("移除")}
            </button>
          </div>
        ))}
        {!assigned.data.length && (
          <p>
            {translate("暂未关联")}
            {kind === "skills" ? translate("技能") : translate("MCP 服务")}
          </p>
        )}
        <label className="field-label">
          {translate("添加能力")}
          <select
            value=""
            disabled={busy}
            onChange={(e) => {
              const item = library.data.find((x) => x.id === e.target.value);
              if (item) void change(item, "add");
            }}
          >
            <option value="">
              {translate("选择工作区已有")}
              {kind === "skills" ? translate("技能") : translate("MCP 服务")}
            </option>
            {library.data
              .filter((x) => !assigned.data.some((a) => a.id === x.id))
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
          </select>
        </label>
      </State>
      <WriteNotice
        {...writes}
        refresh={() => {
          assigned.reload();
          library.reload();
        }}
      />
      {error && (
        <p className="inline-error" role="alert">
          {translate(error)}
        </p>
      )}
    </Card>
  );
}
