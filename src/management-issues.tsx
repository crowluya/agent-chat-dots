import { useEffect, useRef, useState, type ReactNode } from "react";
import { FilePreview } from "./attachment-preview";
import { IssueMarkdown, previewAttachment } from "./issue-markdown";
import { Badge, Button, Card, Empty, Modal, SearchBox } from "./ui";
import { t as translate, getLocale } from "./i18n.ts";
import {
  can,
  managementKey,
  ManagementError,
  type ManagementClient,
} from "./management-client.ts";
import type {
  Capabilities,
  Issue,
  Comment,
  IssueOptions,
  IssuePatch,
  Page,
} from "../contracts/management/index.ts";

export type ManagementUIContext = {
  management: {
    client: ManagementClient;
    capabilities: Capabilities;
    projects?: { id: string; title: string }[];
  };
  projects: { id: string; title: string }[];
  user: { id: string };
  dataVersion: number;
  notify: (message: string) => void;
  projectViewed?: (id: string, at: string) => void;
};
const emptyPage = <T,>(): Page<T> => ({
  items: [],
  total: null,
  nextCursor: null,
  coverage: "complete",
});
const emptyOptions: IssueOptions = {
  statuses: [],
  priorities: [],
  assignees: [],
  defaults: { status: "", priority: "" },
};
const textError = (error: unknown) =>
  error instanceof Error ? error.message : "操作失败，请刷新重试。";
const date = (value: string) =>
  value ? new Date(value).toLocaleString(getLocale()) : "";
const assigneeKey = (a: { kind: string; id: string } | null) =>
  a ? JSON.stringify([a.kind, a.id]) : "";

export function useManagementRead<T>(
  ctx: ManagementUIContext,
  query: unknown,
  initial: T,
  load: (signal: AbortSignal) => Promise<T>,
) {
  const key = managementKey(ctx.management.client.context, "read", query);
  const [cache, setCache] = useState({ key: "", data: initial });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void load(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setCache({ key, data });
      })
      .catch((error) => {
        if (!controller.signal.aborted && error?.code !== "STALE_SESSION")
          setError(textError(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [key, revision, ctx.dataVersion]);
  return {
    data: cache.key === key ? cache.data : initial,
    error,
    loading: loading || (cache.key !== key && !error),
    reload: () => setRevision((r) => r + 1),
    setData: (data: T) => setCache({ key, data }),
  };
}
export function State({
  loading,
  error,
  retry,
  children,
  preserveChildren = false,
}: {
  preserveChildren?: boolean;
  loading: boolean;
  error: string;
  retry: () => void;
  children: ReactNode;
}) {
  if (preserveChildren)
    return (
      <>
        <State loading={loading} error={error} retry={retry}>
          {null}
        </State>
        <div hidden={loading || !!error}>{children}</div>
      </>
    );
  return loading ? (
    <p role="status">{translate("正在加载…")}</p>
  ) : error ? (
    <Empty title={translate("加载失败")} subtitle={error} icon="alert">
      <Button onClick={retry}>{translate("刷新")}</Button>
    </Empty>
  ) : (
    <>{children}</>
  );
}
export function WriteNotice({
  error,
  unknown,
  refresh,
  unlock,
}: {
  error: string;
  unknown: boolean;
  refresh: () => void;
  unlock: () => void;
}) {
  return (
    <>
      {error && (
        <p className="inline-error" role="alert">
          {translate(error)}
        </p>
      )}
      {unknown && (
        <div role="status">
          <p>{translate("操作结果未知。请先刷新记录核对，避免重复提交。")}</p>
          <Button onClick={refresh}>{translate("刷新记录核对")}</Button>
          <Button onClick={unlock}>
            {translate("已核对记录，解除提交锁定")}
          </Button>
        </div>
      )}
    </>
  );
}
export function useWriteState() {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [unknown, setUnknown] = useState(false);
  const run = async (action: () => Promise<void>) => {
    if (lock.current || unknown) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (error) {
      if (error instanceof ManagementError && error.code === "STALE_SESSION")
        return;
      setError(textError(error));
      if (error instanceof ManagementError && error.outcome === "unknown")
        setUnknown(true);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return {
    busy,
    error,
    unknown,
    run,
    unlock: () => {
      setUnknown(false);
      setError("");
    },
  };
}

export function IssueDialog({
  id,
  ctx,
  onClose,
}: {
  id: string;
  ctx: ManagementUIContext;
  onClose: () => void;
}) {
  const { client, capabilities } = ctx.management;
  const detail = useManagementRead<Issue | null>(
    ctx,
    ["issue", id],
    null,
    (s) => client.issue(id, s),
  );
  const issue = detail.data;
  const options = useManagementRead(ctx, ["issue-options"], emptyOptions, (s) =>
    client.options(s),
  );
  const comments = useManagementRead(
    ctx,
    ["comments", id],
    emptyPage<Comment>(),
    (s) => client.comments(id, undefined, s),
  );
  const [older, setOlder] = useState<Comment[]>([]),
    [next, setNext] = useState<string | null>(null),
    [pageError, setPageError] = useState("");
  const [paging, setPaging] = useState(false);
  const [draft, setDraft] = useState(""),
    [suppress, setSuppress] = useState(true);
  const [filePreview, setFilePreview] = useState<{ key: string; id: string }>();
  const writes = useWriteState();
  const contextKey = managementKey(client.context, "issue", id);
  useEffect(() => {
    setOlder([]);
    setNext(comments.data.nextCursor);
    setPageError("");
  }, [comments.data]);
  const currentKey = useRef(contextKey);
  currentKey.current = contextKey;
  const refresh = () => {
    detail.reload();
    comments.reload();
    options.reload();
  };
  const update = (patch: IssuePatch) =>
    writes.run(async () => {
      const result = await client.updateIssue(
        issue?.id || id,
        patch,
        suppress ? "management_only" : "allow_execution",
      );
      detail.setData(result.value);
      ctx.notify(translate("已保存"));
    });
  const rows = [
    ...new Map(
      [...older, ...comments.data.items].map((c) => [c.id, c]),
    ).values(),
  ];
  const writeDisabled = writes.busy || writes.unknown;
  const attachmentsSupported = can(capabilities, "extensions.attachments");
  const attachmentContext = {
    management: { client },
    workspace: { id: client.context.scopeId },
    notify: ctx.notify,
  };
  const openAttachment = (id: string) =>
    setFilePreview({ key: contextKey, id });
  const selectedFile =
    issue && attachmentsSupported && filePreview?.key === contextKey
      ? [
          ...(issue.attachments ?? []),
          ...rows.flatMap((row) => row.attachments ?? []),
        ].find((file) => file.id === filePreview.id)
      : undefined;
  return [
    <Modal
      className="issue-editor"
      key="issue"
      title={issue?.identifier || translate("Issue 详情")}
      onClose={onClose}
      wide
    >
      <State
        loading={detail.loading}
        error={detail.error}
        retry={detail.reload}
      >
        {issue && (
          <>
            <h2>{issue.title}</h2>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={suppress}
                onChange={(e) => setSuppress(e.target.checked)}
              />
              {translate("本次修改暂不启动 Agent")}
            </label>
            {suppress && !can(capabilities, "issues.preventExecution") && (
              <p>
                {translate(
                  capabilities["issues.preventExecution"]?.reason ||
                    "当前连接无法保证不启动 Agent，将拒绝此修改。",
                )}
              </p>
            )}
            {can(capabilities, "issues.update") &&
              (!suppress || can(capabilities, "issues.preventExecution")) && (
                <p className="issue-write-notice" role="status">
                  {suppress
                    ? translate("属性修改会立即保存。")
                    : translate(
                        "属性修改会立即保存，修改或发表评论可能唤醒 Agent。",
                      )}
                </p>
              )}
            <State
              loading={options.loading}
              error={options.error}
              retry={options.reload}
            >
              <div className="issue-property-grid">
                <label>
                  {translate("状态")}
                  <select
                    disabled={
                      writeDisabled ||
                      !can(capabilities, "issues.update") ||
                      (suppress &&
                        !can(capabilities, "issues.preventExecution"))
                    }
                    value={issue.status}
                    onChange={(e) => void update({ status: e.target.value })}
                  >
                    {!options.data.statuses.some(
                      (s) => s.value === issue.status,
                    ) && <option value={issue.status}>{issue.status}</option>}
                    {options.data.statuses.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {translate("优先级")}
                  <select
                    disabled={
                      writeDisabled ||
                      !can(capabilities, "issues.update") ||
                      (suppress &&
                        !can(capabilities, "issues.preventExecution"))
                    }
                    value={issue.priority}
                    onChange={(e) => void update({ priority: e.target.value })}
                  >
                    {options.data.priorities.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {translate("负责人")}
                  <select
                    disabled={
                      writeDisabled ||
                      !can(capabilities, "issues.update") ||
                      (suppress &&
                        !can(capabilities, "issues.preventExecution"))
                    }
                    value={assigneeKey(issue.assignee)}
                    onChange={(e) => {
                      const assignee = options.data.assignees.find(
                        (a) => assigneeKey(a) === e.target.value,
                      );
                      void update({
                        assignee: assignee
                          ? { kind: assignee.kind, id: assignee.id }
                          : null,
                      });
                    }}
                  >
                    <option value="">{translate("未分配")}</option>
                    {issue.assignee &&
                      !options.data.assignees.some(
                        (a) => assigneeKey(a) === assigneeKey(issue.assignee),
                      ) && (
                        <option value={assigneeKey(issue.assignee)}>
                          {translate("当前负责人（不可访问）")}
                        </option>
                      )}
                    {options.data.assignees.map((a) => (
                      <option key={assigneeKey(a)} value={assigneeKey(a)}>
                        {a.name || a.id}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </State>
            <section className="issue-description">
              <IssueMarkdown
                text={
                  issue.description ||
                  (attachmentsSupported && issue.attachments?.length
                    ? ""
                    : translate("暂无描述"))
                }
                attachments={
                  attachmentsSupported ? (issue.attachments ?? []) : undefined
                }
                ctx={attachmentContext}
                onOpen={openAttachment}
              />
            </section>
            <Card title={translate("评论")} icon="chat">
              <State
                loading={comments.loading}
                error={comments.error}
                retry={comments.reload}
              >
                {rows.map((c) => (
                  <div className="issue-comment" key={c.id}>
                    <strong>
                      {c.author.name ||
                        (c.author.id === ctx.user.id
                          ? translate("我")
                          : c.author.kind === "agent"
                            ? translate("智能体")
                            : translate("成员"))}
                    </strong>
                    <small>{date(c.createdAt)}</small>
                    <IssueMarkdown
                      text={c.content}
                      attachments={
                        attachmentsSupported ? (c.attachments ?? []) : undefined
                      }
                      ctx={attachmentContext}
                      onOpen={openAttachment}
                    />
                  </div>
                ))}
                {!rows.length && <p>{translate("暂无评论")}</p>}
                {comments.data.warning && (
                  <p role="alert">{comments.data.warning}</p>
                )}
                {pageError && <p role="alert">{pageError}</p>}
                {next && (
                  <Button
                    disabled={paging}
                    onClick={() => {
                      const expectedKey = contextKey;
                      setPaging(true);
                      setPageError("");
                      void client
                        .comments(id, next)
                        .then((page) => {
                          if (currentKey.current !== expectedKey) return;
                          setOlder((old) => [...page.items, ...old]);
                          setNext(page.nextCursor);
                          if (page.warning) setPageError(page.warning);
                        })
                        .catch((e) => {
                          if (currentKey.current === expectedKey)
                            setPageError(textError(e));
                        })
                        .finally(() => {
                          if (currentKey.current === expectedKey)
                            setPaging(false);
                        });
                    }}
                  >
                    {translate("加载更早评论")}
                  </Button>
                )}
              </State>
              {can(capabilities, "comments.add") ? (
                <>
                  <label className="field-label">
                    {translate("添加评论")}
                    <textarea
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      placeholder={translate("记录进展或讨论下一步…")}
                    />
                  </label>
                  {!suppress && (
                    <p role="status">
                      {translate(
                        "允许后端原生执行和唤醒；保存不代表执行完成。",
                      )}
                    </p>
                  )}
                  <Button
                    primary
                    disabled={
                      writeDisabled ||
                      !draft.trim() ||
                      (suppress &&
                        !can(capabilities, "comments.preventExecution"))
                    }
                    onClick={() =>
                      void writes.run(async () => {
                        await client.addComment(
                          issue.id,
                          draft,
                          suppress ? "management_only" : "allow_execution",
                        );
                        setDraft("");
                        ctx.notify(translate("评论已保存"));
                        comments.reload();
                      })
                    }
                  >
                    {translate("发表评论")}
                  </Button>
                </>
              ) : (
                <p>
                  {translate(
                    capabilities["comments.add"]?.reason ||
                      "当前连接不支持添加评论",
                  )}
                </p>
              )}
            </Card>
          </>
        )}
      </State>
      <WriteNotice {...writes} refresh={refresh} />
    </Modal>,
    selectedFile && (
      <FilePreview
        key="file"
        file={previewAttachment(selectedFile)}
        ctx={attachmentContext}
        onClose={() => setFilePreview(undefined)}
      />
    ),
  ];
}

export function IssuesModule({
  ctx,
  project,
  onIssue,
}: {
  ctx: ManagementUIContext;
  project?: string;
  onIssue?: (id: string) => void;
}) {
  const { client, capabilities } = ctx.management;
  const [search, setSearch] = useState(""),
    [scope, setScope] = useState<"all" | "human" | "agent">("all"),
    [status, setStatus] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const [selected, setSelected] = useState(
    () =>
      new URLSearchParams(
        typeof location === "undefined" ? "" : location.hash.split("?")[1],
      ).get("issue") || "",
  );
  const [create, setCreate] = useState(false);
  const options = useManagementRead(ctx, ["issue-options"], emptyOptions, (s) =>
    client.options(s),
  );
  const filters = {
    search: search || undefined,
    status: status || undefined,
    assignee: scope === "all" ? undefined : scope,
    projectId: project,
    cursor: cursors.at(-1),
  };
  const query = useManagementRead(
    ctx,
    ["issues", filters],
    emptyPage<Issue>(),
    (s) => client.issues(filters, s),
  );
  useEffect(() => {
    const latest = query.data.items
      .map((i) => i.updatedAt)
      .filter(Boolean)
      .sort()
      .at(-1);
    if (project && latest && !query.error && !query.loading)
      ctx.projectViewed?.(project, latest);
  }, [project, query.data, query.error, query.loading]);
  const changeFilter = (action: () => void) => {
    setCursors([]);
    action();
  };
  return (
    <section
      className={`live-module-page ${project ? "" : "workspace-page page-pad"}`}
    >
      <header className="page-heading">
        <h1>{project ? translate("Issue 动态") : "Issues"}</h1>
        <div className="grow" />
        <Button
          icon="refresh"
          onClick={() => {
            query.reload();
            options.reload();
          }}
        >
          {translate("刷新")}
        </Button>
        {can(capabilities, "issues.create") && (
          <Button primary icon="plus" onClick={() => setCreate(true)}>
            {translate("新建 Issue")}
          </Button>
        )}
      </header>
      <div className="issue-live-toolbar">
        <div className="live-tabs">
          {(
            [
              ["all", "全部"],
              ["human", "给人的"],
              ["agent", "给智能体的"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              aria-pressed={scope === value}
              className={scope === value ? "active" : ""}
              onClick={() => changeFilter(() => setScope(value))}
            >
              {translate(label)}
            </button>
          ))}
        </div>
        <SearchBox
          value={search}
          onChange={(v) => changeFilter(() => setSearch(v))}
          placeholder={translate("搜索 Issue…")}
        />
        <select
          aria-label={translate("筛选 Issue 状态")}
          value={status}
          onChange={(e) => changeFilter(() => setStatus(e.target.value))}
        >
          <option value="">{translate("全部状态")}</option>
          {options.data.statuses.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      </div>
      {(search || status || scope !== "all") && (
        <Button
          icon="x"
          className="reset-issue-filters"
          onClick={() =>
            changeFilter(() => {
              setSearch("");
              setStatus("");
              setScope("all");
            })
          }
        >
          {translate("重置筛选")}
        </Button>
      )}
      {options.error && <p role="alert">{options.error}</p>}
      <State loading={query.loading} error={query.error} retry={query.reload}>
        <div className="issue-table-scroll">
          <table className="live-issue-table issues-list">
            <thead>
              <tr>
                <th>Issue</th>
                <th>{translate("状态")}</th>
                <th>{translate("负责人")}</th>
                <th>{translate("优先级")}</th>
                <th>{translate("更新")}</th>
              </tr>
            </thead>
            <tbody>
              {query.data.items.map((i) => (
                <tr key={i.id}>
                  <td>
                    <button
                      onClick={() =>
                        onIssue ? onIssue(i.id) : setSelected(i.id)
                      }
                    >
                      <small>{i.identifier || i.id.slice(0, 8)}</small>
                      <strong>{i.title}</strong>
                    </button>
                  </td>
                  <td>
                    <Badge tone={i.status === "blocked" ? "red" : "blue"}>
                      {options.data.statuses.find((s) => s.value === i.status)
                        ?.label || i.status}
                    </Badge>
                  </td>
                  <td data-label={translate("负责人")}>
                    {options.data.assignees.find(
                      (a) => assigneeKey(a) === assigneeKey(i.assignee),
                    )?.name ||
                      (i.assignee
                        ? translate("当前负责人")
                        : translate("未分配"))}
                  </td>
                  <td data-label={translate("优先级")}>
                    {options.data.priorities.find((p) => p.value === i.priority)
                      ?.label || i.priority}
                  </td>
                  <td data-label={translate("更新")}>{date(i.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!query.data.items.length && (
          <Empty
            title={translate("没有匹配的 Issue")}
            subtitle={translate("试试其他筛选条件，或创建一个新任务。")}
            icon="file"
          />
        )}
        {query.data.warning && <p role="alert">{query.data.warning}</p>}
        <div className="pagination">
          <small>
            {query.data.total === null
              ? translate("总数未知")
              : `${translate("共")}${query.data.total} ${translate("条")}`}
          </small>
          <Button
            disabled={!cursors.length}
            onClick={() => setCursors((c) => c.slice(0, -1))}
          >
            {translate("上一页")}
          </Button>
          <Button
            disabled={!query.data.nextCursor}
            onClick={() => setCursors((c) => [...c, query.data.nextCursor!])}
          >
            {translate("下一页")}
          </Button>
        </div>
      </State>
      {selected && (
        <IssueDialog
          id={selected}
          ctx={ctx}
          onClose={() => {
            setSelected("");
            query.reload();
          }}
        />
      )}
      {create && (
        <IssueCreate
          ctx={ctx}
          project={project}
          onClose={() => setCreate(false)}
          onSaved={(id) => {
            setCreate(false);
            setCursors([]);
            query.reload();
            setSelected(id);
          }}
        />
      )}
    </section>
  );
}
function IssueCreate({
  ctx,
  project,
  onClose,
  onSaved,
}: {
  ctx: ManagementUIContext;
  project?: string;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const [title, setTitle] = useState(""),
    [description, setDescription] = useState(""),
    [projectId, setProjectId] = useState(project || "");
  const writes = useWriteState();
  const [suppress, setSuppress] = useState(true);
  const [matches, setMatches] = useState<Issue[] | null>(null);
  const [verificationError, setVerificationError] = useState("");
  return (
    <Modal title={translate("新建 Issue")} onClose={onClose} wide>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void writes.run(async () => {
            const result = await ctx.management.client.createIssue({
              title,
              description,
              projectId: projectId || null,
              intent: suppress ? "management_only" : "allow_execution",
            });
            onSaved(result.value.id);
          });
        }}
      >
        <label className="field-label">
          {translate("标题")}
          <input
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="field-label">
          {translate("描述")}
          <textarea
            rows={6}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <label className="field-label">
          {translate("项目")}
          <select
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          >
            <option value="">{translate("未关联项目")}</option>
            {(ctx.management.projects || ctx.projects).map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </label>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={suppress}
            onChange={(e) => setSuppress(e.target.checked)}
          />
          {translate("保存本次修改但不启动 Agent")}
        </label>
        {suppress &&
          !can(ctx.management.capabilities, "issues.preventExecution") && (
            <p>
              {translate(
                ctx.management.capabilities["issues.preventExecution"]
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
            setVerificationError("");
            void ctx.management.client
              .issues({ search: title })
              .then((page) => setMatches(page.items))
              .catch((error) => setVerificationError(textError(error)));
          }}
        />
        {verificationError && <p role="alert">{verificationError}</p>}
        {matches && (
          <div role="status">
            <p>{translate("请核对匹配的 Issue；本次核对不会重新提交。")}</p>
            {matches.map((issue) => (
              <Button key={issue.id} onClick={() => onSaved(issue.id)}>
                {issue.identifier || issue.id} · {issue.title}
              </Button>
            ))}
            {!matches.length && <p>{translate("没有匹配的 Issue")}</p>}
          </div>
        )}
        <div className="modal-actions">
          <Button onClick={onClose}>{translate("取消")}</Button>
          <Button
            type="submit"
            primary
            disabled={
              !can(ctx.management.capabilities, "issues.create") ||
              writes.busy ||
              writes.unknown ||
              (suppress &&
                !can(ctx.management.capabilities, "issues.preventExecution"))
            }
          >
            {translate("创建 Issue")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
