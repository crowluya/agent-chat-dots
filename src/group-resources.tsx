import { t as translate } from "./i18n.ts";
import { useEffect, useState } from "react";
import { api, errorText, jsonBody, type Group, type Issue } from "./api";
import type { AppContext } from "./live";
import type {
  CredentialReference,
  GroupResources,
} from "./group-resources-model";
import { Button, IconButton, Modal } from "./ui";

function IssueLookup({
  ctx,
  onPick,
  label = translate("搜索关联 Issue"),
}: {
  ctx: AppContext;
  onPick: (issue: Issue) => void;
  label?: string;
}) {
  const [query, setQuery] = useState(""),
    [rows, setRows] = useState<Issue[]>([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false);
  useEffect(() => {
    setRows([]);
    setError("");
    if (query.trim().length < 2) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setLoading(true);
      void api<Issue[] | { issues: Issue[] }>(
        `/api/issues/search?q=${encodeURIComponent(query.trim())}&limit=8&include_closed=true`,
        ctx.workspace.id,
        { signal: controller.signal },
      )
        .then((result) => {
          if (!controller.signal.aborted)
            setRows(Array.isArray(result) ? result : result.issues || []);
        })
        .catch((e) => {
          if (!controller.signal.aborted) setError(errorText(e));
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, ctx.workspace.id]);
  return (
    <div className="resource-issue-search">
      <input
        aria-label={label}
        placeholder={translate("输入 Issue 编号或标题，至少 2 个字")}
        maxLength={120}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {loading && <small role="status">{translate("正在搜索…")}</small>}
      {error && <p role="alert">{translate(error)}</p>}
      {query.trim().length >= 2 && !loading && !error && !rows.length && (
        <small>{translate("暂无匹配结果")}</small>
      )}
      <div>
        {rows.map((issue) => (
          <button
            type="button"
            key={issue.id}
            onClick={() => {
              onPick(issue);
              setQuery("");
            }}
          >
            <strong>{issue.identifier || issue.id.slice(0, 8)}</strong>
            <span>{issue.title}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
function Machine({
  ctx,
  value,
  onChange,
  label,
  disabled,
}: {
  ctx: AppContext;
  value: string;
  onChange: (v: string) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <label>
      {label}
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
      >
        <option value="">{translate("选择路径所在的机器 / 运行时")}</option>
        {ctx.runtimes.map((r) => (
          <option key={r.id} value={r.id}>
            {r.custom_name || r.name} · {r.device_info || r.provider}
            {r.status === "offline" ? translate("（离线）") : ""}
          </option>
        ))}
      </select>
    </label>
  );
}
const empty = (): GroupResources => ({ credentials: [], issues: [] });
const repoEmpty = () => ({
  url: "",
  branch: "main",
  local_path: "",
  runtime_id: "",
});
const artifactEmpty = () => ({
  local_path: "",
  runtime_id: "",
  public_base_url: "",
});
export function GroupResourceSummary({
  ctx,
  group,
  onEdit,
  onIssue,
}: {
  ctx: AppContext;
  group: Group;
  onEdit: () => void;
  onIssue: (id: string) => void;
}) {
  const r = group.resources;
  const machine = (id: string) => {
    const rt = ctx.runtimes.find((x) => x.id === id);
    return rt?.custom_name || rt?.name || translate("机器待确认");
  };
  return (
    <div className="group-resource-summary">
      <Button icon="settings" onClick={onEdit}>
        {translate("设置群资源")}
      </Button>
      {!r?.repository &&
        !r?.artifacts &&
        !r?.credentials.length &&
        !r?.issues.length && (
          <p>
            {translate(
              "指定项目目录、外链文件位置，或关联工具库 Issue，供群内 Agent 按需查阅。",
            )}
          </p>
        )}
      {r?.repository && (
        <div>
          <strong>GitHub · {r.repository.branch}</strong>
          {r.repository.url && (
            <a href={r.repository.url} target="_blank" rel="noreferrer">
              {r.repository.url}
            </a>
          )}
          {r.repository.local_path && (
            <>
              <code>{r.repository.local_path}</code>
              <small>{machine(r.repository.runtime_id)}</small>
            </>
          )}
        </div>
      )}
      {r?.artifacts && (
        <div>
          <strong>{translate("外链文件")}</strong>
          <code>{r.artifacts.local_path || translate("未指定文件夹")}</code>
          <small>{machine(r.artifacts.runtime_id)}</small>
          {r.artifacts.public_base_url && (
            <span>{r.artifacts.public_base_url}</span>
          )}
        </div>
      )}
      {!!r?.credentials.length && (
        <div>
          <strong>
            {translate("凭据位置（")}
            {r.credentials.length}）
          </strong>
          {r.credentials.map((c, i) => (
            <div key={i}>
              <span>{c.label}</span>
              {c.file_path && (
                <>
                  <code>{c.file_path}</code>
                  <small>
                    {machine(c.runtime_id)} · {c.env_vars.join(", ")}
                  </small>
                </>
              )}
              {c.issue_id && (
                <button
                  className="blue-text"
                  onClick={() => onIssue(c.issue_id)}
                >
                  {translate("查看工具库 Issue")}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {!!r?.issues.length && (
        <div>
          <strong>{translate("资源 Issue")}</strong>
          {r.issues.map((i) => (
            <button
              key={i.id}
              className="resource-issue-link"
              onClick={() => onIssue(i.id)}
            >
              {i.purpose || i.id.slice(0, 8)}
            </button>
          ))}
        </div>
      )}
      {group.resource_binding && (
        <p className="resource-bound">
          {translate("已绑定原地开发：")}
          {ctx.projects.find((p) => p.id === group.resource_binding?.project_id)
            ?.title || translate("关联项目")}
        </p>
      )}
    </div>
  );
}
export function GroupResourcesDialog({
  ctx,
  group,
  onClose,
  onSaved,
}: {
  ctx: AppContext;
  group: Group;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const [saved, setSaved] = useState(group),
    [value, setValue] = useState<GroupResources>(() =>
      structuredClone(group.resources || empty()),
    ),
    [envText, setEnvText] = useState(
      () =>
        group.resources?.credentials.map((c) => c.env_vars.join(", ")) || [],
    ),
    [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [project, setProject] = useState(group.project_ids[0] || "");
  const update = (next: GroupResources) => {
    setValue(next);
    setDirty(true);
    setNotice("");
  };
  const credential = (index: number, patch: Partial<CredentialReference>) =>
    update({
      ...value,
      credentials: value.credentials.map((c, i) =>
        i === index ? { ...c, ...patch } : c,
      ),
    });
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    const resources = {
      ...value,
      credentials: value.credentials.map((c, i) => ({
        ...c,
        env_vars: (envText[i] || "").split(/[,\s]+/).filter(Boolean),
      })),
    };
    const latest = await api<Group>(
      `/app/groups/${group.id}`,
      ctx.workspace.id,
      jsonBody({ resources, expected_revision: saved.revision || 0 }, "PATCH"),
    );
    setSaved(latest);
    setValue(latest.resources || empty());
    setDirty(false);
    setNotice(
      translate("资源位置已保存，后续群消息与 Agent 转交会携带这些引用。"),
    );
    await onSaved();
  }
  async function reload() {
    const latest = await api<Group>(
      `/app/groups/${group.id}`,
      ctx.workspace.id,
    );
    setSaved(latest);
    setValue(structuredClone(latest.resources || empty()));
    setEnvText(
      latest.resources?.credentials.map((c) => c.env_vars.join(", ")) || [],
    );
    setDirty(false);
  }
  const repo = value.repository || repoEmpty(),
    artifacts = value.artifacts || artifactEmpty();
  return (
    <Modal
      title={translate("群资源设置")}
      wide
      onClose={busy ? () => {} : onClose}
    >
      <form
        className="group-resources-editor"
        onSubmit={(e) => {
          e.preventDefault();
          void run(save);
        }}
      >
        <p>
          {translate(
            "位置引用随群消息共享给回应的 Agent；文件内容不会由网页读取或保存。仅在对应机器上按需使用。解除群关联不会删除项目原有资源。",
          )}
        </p>
        <fieldset disabled={busy}>
          <legend>{translate("GitHub 与持续开发目录")}</legend>
          <label>
            {translate("仓库地址")}
            <input
              aria-label={translate("GitHub 仓库地址")}
              placeholder="https://github.com/owner/project"
              maxLength={512}
              value={repo.url}
              onChange={(e) =>
                update({
                  ...value,
                  repository: { ...repo, url: e.target.value },
                })
              }
            />
          </label>
          <div className="resource-field-grid">
            <label>
              {translate("主分支")}
              <input
                aria-label={translate("GitHub 主分支")}
                value={repo.branch}
                maxLength={128}
                onChange={(e) =>
                  update({
                    ...value,
                    repository: { ...repo, branch: e.target.value },
                  })
                }
              />
            </label>
            <Machine
              ctx={ctx}
              value={repo.runtime_id}
              label={translate("项目目录所在机器")}
              onChange={(runtime_id) =>
                update({ ...value, repository: { ...repo, runtime_id } })
              }
            />
          </div>
          <label>
            {translate("项目工作目录")}
            <input
              aria-label={translate("项目工作目录")}
              placeholder="/Users/you/Projects/project"
              value={repo.local_path}
              maxLength={512}
              onChange={(e) =>
                update({
                  ...value,
                  repository: { ...repo, local_path: e.target.value },
                })
              }
            />
          </label>
          <small>
            {translate(
              "Agent 继续使用此目录，先核对 remote、分支和未提交修改。保存引用后，可在下方绑定为项目的原地执行目录。",
            )}
          </small>
        </fieldset>
        <fieldset disabled={busy}>
          <legend>{translate("外链文件与交付位置")}</legend>
          <Machine
            ctx={ctx}
            value={artifacts.runtime_id}
            label={translate("外链文件所在机器")}
            onChange={(runtime_id) =>
              update({ ...value, artifacts: { ...artifacts, runtime_id } })
            }
          />
          <label>
            {translate("产出文件夹")}
            <input
              aria-label={translate("外链文件目录")}
              placeholder="/Users/you/Public/project-deliveries"
              value={artifacts.local_path}
              maxLength={512}
              onChange={(e) =>
                update({
                  ...value,
                  artifacts: { ...artifacts, local_path: e.target.value },
                })
              }
            />
          </label>
          <label>
            {translate("外链地址前缀（可选）")}
            <input
              aria-label={translate("外链地址前缀")}
              placeholder="https://files.example.com/project/"
              value={artifacts.public_base_url}
              maxLength={512}
              onChange={(e) =>
                update({
                  ...value,
                  artifacts: { ...artifacts, public_base_url: e.target.value },
                })
              }
            />
          </label>
          <small>
            {translate(
              "此处定义交付约定。Agent 在任务要求交付时写入指定位置；地址映射或托管尚未配置时，不会凭路径编造可用外链。",
            )}
          </small>
        </fieldset>
        <fieldset disabled={busy}>
          <legend>{translate("凭据文件与工具库 Issue")}</legend>
          <p>
            {translate(
              "例如 GitHub PAT、Vercel token、DataForSEO 凭据。只填文件位置和变量名，或关联说明存放位置的 Issue。",
            )}
          </p>
          {value.credentials.map((c, i) => (
            <div className="credential-reference" key={i}>
              <div className="resource-row-heading">
                <strong>
                  {translate("凭据引用")}
                  {i + 1}
                </strong>
                <IconButton
                  icon="x"
                  title={translate("移除凭据引用{0}", [i + 1])}
                  onClick={() => {
                    update({
                      ...value,
                      credentials: value.credentials.filter((_, n) => n !== i),
                    });
                    setEnvText((old) => old.filter((_, n) => n !== i));
                  }}
                />
              </div>
              <label>
                {translate("名称")}
                <input
                  aria-label={translate("凭据名称{0}", [i + 1])}
                  placeholder="GitHub PAT / Vercel / DataForSEO"
                  value={c.label}
                  maxLength={60}
                  onChange={(e) => credential(i, { label: e.target.value })}
                />
              </label>
              <Machine
                ctx={ctx}
                value={c.runtime_id}
                label={translate("凭据所在机器{0}", [i + 1])}
                onChange={(runtime_id) => credential(i, { runtime_id })}
              />
              <label>
                {translate("文件位置")}
                <input
                  aria-label={translate("凭据文件位置{0}", [i + 1])}
                  placeholder="/Users/you/.config/project/credentials.env"
                  value={c.file_path}
                  maxLength={512}
                  onChange={(e) => credential(i, { file_path: e.target.value })}
                />
              </label>
              <label>
                {translate("环境变量名（逗号分隔）")}
                <input
                  aria-label={translate("凭据变量名{0}", [i + 1])}
                  placeholder={translate("GH_TOKEN 或 VERCEL_TOKEN")}
                  value={envText[i] || ""}
                  onChange={(e) => {
                    setEnvText((old) =>
                      old.map((s, n) => (n === i ? e.target.value : s)),
                    );
                    setDirty(true);
                  }}
                />
              </label>
              {c.issue_id && (
                <div className="resource-row-heading">
                  <small>
                    {translate("已关联 Issue：")}
                    {c.issue_id.slice(0, 8)}
                  </small>
                  <button
                    type="button"
                    onClick={() => credential(i, { issue_id: "" })}
                  >
                    {translate("取消关联")}
                  </button>
                </div>
              )}
              <IssueLookup
                ctx={ctx}
                label={translate("搜索凭据Issue{0}", [i + 1])}
                onPick={(issue) => credential(i, { issue_id: issue.id })}
              />
            </div>
          ))}
          <Button
            disabled={busy || value.credentials.length >= 8}
            icon="plus"
            onClick={() => {
              update({
                ...value,
                credentials: [
                  ...value.credentials,
                  {
                    label: "",
                    file_path: "",
                    runtime_id: repo.runtime_id,
                    env_vars: [],
                    issue_id: "",
                  },
                ],
              });
              setEnvText((old) => [...old, ""]);
            }}
          >
            {translate("添加凭据位置")}
          </Button>
        </fieldset>
        <fieldset disabled={busy}>
          <legend>{translate("关联资源说明 Issue")}</legend>
          {value.issues.map((issue, i) => (
            <div className="resource-issue-row" key={issue.id}>
              <label>
                {translate("用途 / 说明")}
                <input
                  aria-label={translate("资源Issue用途{0}", [i + 1])}
                  value={issue.purpose}
                  maxLength={120}
                  onChange={(e) =>
                    update({
                      ...value,
                      issues: value.issues.map((r, n) =>
                        n === i ? { ...r, purpose: e.target.value } : r,
                      ),
                    })
                  }
                />
                <small>{issue.id.slice(0, 8)}</small>
              </label>
              <IconButton
                icon="x"
                title={translate("移除资源Issue{0}", [i + 1])}
                onClick={() =>
                  update({
                    ...value,
                    issues: value.issues.filter((x) => x.id !== issue.id),
                  })
                }
              />
            </div>
          ))}
          {value.issues.length < 8 && (
            <IssueLookup
              ctx={ctx}
              onPick={(issue) => {
                if (!value.issues.some((i) => i.id === issue.id))
                  update({
                    ...value,
                    issues: [
                      ...value.issues,
                      { id: issue.id, purpose: issue.title.slice(0, 120) },
                    ],
                  });
              }}
            />
          )}
          <small>
            {translate(
              "仅携带 Issue ID 和用途，Agent 需要时按自身权限读取，不把整份文档塞入每轮聊天。",
            )}
          </small>
        </fieldset>
        {error && (
          <p className="inline-error" role="alert">
            {translate(error)}
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(reload)}
            >
              {translate("重新载入资源设置")}
            </button>
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        <div className="modal-actions">
          <Button disabled={busy} onClick={onClose}>
            {translate("关闭")}
          </Button>
          <Button primary type="submit" disabled={busy || !dirty}>
            {busy ? translate("处理中…") : translate("保存资源引用")}
          </Button>
        </div>
      </form>
      <section className="resource-native-binding">
        <h3>{translate("绑定到项目执行目录")}</h3>
        <p>
          {translate(
            "将已保存的仓库、主分支和目录同步到所选项目资源。该机器上的后续项目任务会使用 in_place 模式，在目录内串行开发。不会覆盖该项目已绑定的其他目录。",
          )}
        </p>
        <select
          aria-label={translate("资源执行项目")}
          value={project}
          disabled={busy || !saved.project_ids.length}
          onChange={(e) => setProject(e.target.value)}
        >
          <option value="">{translate("先关联一个项目")}</option>
          {saved.project_ids.map((id) => (
            <option key={id} value={id}>
              {ctx.projects.find((p) => p.id === id)?.title || id}
            </option>
          ))}
        </select>
        <Button
          disabled={
            busy ||
            dirty ||
            !project ||
            !saved.resources?.repository?.local_path
          }
          onClick={() =>
            void run(async () => {
              const latest = await api<Group>(
                `/app/groups/${group.id}/bind-resources`,
                ctx.workspace.id,
                jsonBody({
                  project_id: project,
                  expected_revision: saved.revision || 0,
                }),
              );
              setSaved(latest);
              setNotice(
                translate("已核对原生项目资源：后续任务在指定目录串行执行。"),
              );
              await onSaved();
            })
          }
        >
          {translate("绑定原地开发目录")}
        </Button>
        {dirty && (
          <small>{translate("先保存资源引用，再绑定执行目录。")}</small>
        )}
        {saved.resource_binding && (
          <small>
            {translate("已绑定项目：")}
            {ctx.projects.find(
              (p) => p.id === saved.resource_binding?.project_id,
            )?.title || saved.resource_binding.project_id}
          </small>
        )}
      </section>
    </Modal>
  );
}
