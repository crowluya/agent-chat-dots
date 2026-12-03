import { cachePrincipal, managementKey } from "./management-client";
import { useViewport, usePageVisible } from "./use-viewport";
import { t as translate } from "./i18n.ts";
import { AgentAvatar } from "./agent-avatar";
import { compactIssueActivity, type IssueTask } from "./compact-issue-model";
import { useToolCardSize } from "./use-tool-card-size";
import {
  formatGenerationSpeed,
  generationPresentation,
} from "./generation-speed";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  resolveIssueReference,
  uniqueIssueReferences,
  type IssueAliases,
} from "./issue-reference-model";
import {
  api,
  statusText,
  dateLabel,
  type Agent,
  type Issue,
  type TaskLog,
  type ChatMessage,
  type PendingTask,
} from "./api";
import { Badge, Button, Icon } from "./ui";
import type { AppContext } from "./live";
import { useNative } from "./use-native";
import { TokenCount } from "./token-count";
import { usageTotal } from "./usage-date-range";
import {
  chatTaskPageSize,
  chatTaskUsageEndpoint,
  readOlderChatTask,
  replyTokenTotals,
} from "./chat-task-usage";
import {
  readTaskMessages,
  TASK_MESSAGE_POLL_MS,
  mergeReplyRows,
} from "./task-messages";
import { useTaskMetrics } from "./use-task-metrics";
import { withMetricSnapshot } from "./metrics-events";
import { prChecks, safeWebURL, type PullRequest } from "./chat-model";
import {
  replySegments,
  replyIssueReferences,
  toolSegmentRun,
} from "./chat-reply-model";
import {
  activityDuration,
  activitySummary,
  isActiveRun,
  toolActivity,
  orderedLogs,
  type ActivityRun,
} from "./tool-activity";
export function PullRequestCard({ pr }: { pr: PullRequest }) {
  const url = safeWebURL(pr.html_url);
  if (!url) return null;
  return (
    <article className="multica-pr-card">
      <div className="flex">
        <Icon name="github" />
        <strong>{pr.title || `Pull Request #${pr.number}`}</strong>
        <Badge>
          {(
            {
              merged: translate("已合并"),
              closed: translate("已关闭"),
              draft: translate("草稿"),
              open: translate("待合并"),
            } as Record<string, string>
          )[pr.state] || pr.state}
        </Badge>
      </div>
      <small>
        {pr.repo_owner}/{pr.repo_name} · #{pr.number}
        {pr.author_login ? ` · ${pr.author_login}` : ""}
      </small>
      {pr.branch && <code>{pr.branch}</code>}
      {!!pr.changed_files && (
        <p className="pr-diff">
          <span>+{pr.additions || 0}</span>
          <span>−{pr.deletions || 0}</span>
          {pr.changed_files} {translate("个文件")}
        </p>
      )}
      <small>
        {prChecks(pr)}
        {pr.snapshot_fetched_at
          ? ` · ${dateLabel(pr.snapshot_fetched_at, true)}`
          : ""}
      </small>
      <a href={url} target="_blank" rel="noopener noreferrer">
        {translate("查看")}
        {pr.provider === "gitlab" ? "MR" : "PR"} #{pr.number}{" "}
        <Icon name="external" size={13} />
      </a>
    </article>
  );
}
export function NativeIssueCard({
  ctx,
  id,
  onIssue,
  onLogs,
  onResolve,
}: {
  ctx: AppContext;
  id: string;
  onIssue: (id: string) => void;
  onLogs?: (id: string) => void;
  onResolve?: (reference: string, issue: Issue) => void;
}) {
  const { ref, visible } = useViewport();
  const [revision, setRevision] = useState(0);
  const issue = useNative<Issue | null>(
    `/api/issues/${encodeURIComponent(id)}`,
    ctx,
    null,
    revision,
    undefined,
    undefined,
    15000,
    visible,
  );
  const canonical = issue.data?.id;
  useEffect(() => {
    if (issue.data) onResolve?.(id, issue.data);
  }, [id, issue.data, onResolve]);
  const prs = useNative<{ pull_requests: PullRequest[] }>(
    canonical ? `/api/issues/${canonical}/pull-requests` : null,
    ctx,
    { pull_requests: [] },
    revision,
    undefined,
    undefined,
    15000,
    visible,
  );
  const runs = useNative<{ tasks: NativeTask[] }>(
    canonical ? `/api/issues/${canonical}/active-task` : null,
    ctx,
    { tasks: [] },
    revision,
    undefined,
    undefined,
    15000,
    visible,
  );
  const members = useNative<{ user_id: string; name: string }[]>(
    canonical ? `/api/workspaces/${ctx.workspace.id}/members` : null,
    ctx,
    [],
    revision,
    undefined,
    undefined,
    15000,
    visible,
  );
  const squads = useNative<{ id: string; name: string }[]>(
    canonical ? "/api/squads" : null,
    ctx,
    [],
    revision,
    undefined,
    undefined,
    15000,
    visible,
  );
  const assigned =
    issue.data?.assignee_type === "agent"
      ? ctx.agents.find((a) => a.id === issue.data?.assignee_id)?.name
      : issue.data?.assignee_type === "member"
        ? members.data.find((m) => m.user_id === issue.data?.assignee_id)?.name
        : squads.data.find((s) => s.id === issue.data?.assignee_id)?.name;
  const project = ctx.projects.find((p) => p.id === issue.data?.project_id);
  return (
    <div ref={ref} className="native-issue-reference" data-issue-reference={id}>
      {issue.error && !issue.hasData ? (
        <div className="reference-error">
          <span>
            {id} {translate("· 无法读取 Issue")}
          </span>
          <small>{issue.error}</small>
          <button onClick={() => setRevision((v) => v + 1)}>
            {translate("重新读取")}
          </button>
        </div>
      ) : issue.data ? (
        <>
          {issue.stale && (
            <small className="reference-error">
              {translate("Issue 更新失败，当前显示上次读取的信息。")}
              <button onClick={() => setRevision((v) => v + 1)}>
                {translate("重新读取")}
              </button>
            </small>
          )}
          <article className="multica-issue-card">
            <div className="flex">
              <Icon name="file" />
              <button className="blue-text" onClick={() => onIssue(canonical!)}>
                {issue.data.identifier || id}
              </button>
              <Badge tone="blue">
                {statusText[issue.data.status] || issue.data.status}
              </Badge>
            </div>
            <h4>{issue.data.title}</h4>
            <dl className="detail-pairs">
              <dt>{translate("项目")}</dt>
              <dd>{project?.title || translate("未关联项目")}</dd>
              <dt>{translate("负责人")}</dt>
              <dd>
                {assigned ||
                  (issue.data.assignee_id
                    ? translate("负责人信息暂不可用")
                    : translate("未分配"))}
              </dd>
            </dl>
            {runs.error ? (
              <small>{translate("执行状态暂时无法读取")}</small>
            ) : (
              runs.data.tasks.map((t) => (
                <div className="issue-active-task" key={t.id}>
                  <span>
                    {statusText[t.status] || t.status} ·{" "}
                    {ctx.agents.find((a) => a.id === t.agent_id)?.name ||
                      translate("智能体")}
                  </span>
                  {onLogs && (
                    <button className="blue-text" onClick={() => onLogs(t.id)}>
                      {translate("查看日志")}
                    </button>
                  )}
                </div>
              ))
            )}
            <div className="flex">
              <Button onClick={() => onIssue(canonical!)}>
                {translate("查看进度与讨论")}
              </Button>
              <small>{dateLabel(issue.data.updated_at, true)}</small>
            </div>
          </article>
          {prs.error ? (
            <small className="reference-error">
              {translate("关联 PR 暂时无法读取")}{" "}
              <button onClick={() => setRevision((v) => v + 1)}>
                {translate("重试")}
              </button>
            </small>
          ) : prs.data.pull_requests.length ? (
            prs.data.pull_requests.map((pr) => (
              <PullRequestCard key={pr.id} pr={pr} />
            ))
          ) : !prs.loading ? (
            <small className="native-pr-empty">
              {translate("尚无关联 PR")}
            </small>
          ) : (
            <small>{translate("正在读取关联 PR…")}</small>
          )}
        </>
      ) : (
        <small>
          {id} ·{" "}
          {visible ? translate("正在读取 Issue…") : translate("Issue 引用")}
        </small>
      )}
    </div>
  );
}
export function CompactIssueCard({
  ctx,
  id,
  onIssue,
  onResolve,
}: {
  ctx: AppContext;
  id: string;
  onIssue: (id: string) => void;
  onResolve?: (reference: string, issue: Issue) => void;
}) {
  const { ref, visible } = useViewport();
  const [revision, setRevision] = useState(0);
  const issue = useNative<Issue | null>(
    `/api/issues/${encodeURIComponent(id)}`,
    ctx,
    null,
    revision,
    undefined,
    undefined,
    5000,
    visible,
  );
  const canonical = issue.data?.id;
  useEffect(() => {
    if (issue.data) onResolve?.(id, issue.data);
  }, [id, issue.data, onResolve]);
  const runs = useNative<{ tasks: IssueTask[] }>(
    canonical ? `/api/issues/${canonical}/active-task` : null,
    ctx,
    { tasks: [] },
    revision,
    undefined,
    undefined,
    5000,
    visible,
  );
  const activity = issue.data
    ? compactIssueActivity(
        issue.data,
        runs.data.tasks,
        !issue.error && !issue.stale,
        !runs.error && !runs.stale,
      )
    : null;
  return (
    <div
      ref={ref}
      className="compact-issue-reference"
      data-issue-reference={id}
    >
      {issue.data && activity ? (
        <>
          <button
            type="button"
            className={`compact-issue-card ${activity.blocked ? "is-blocked" : ""} ${activity.working ? "is-working" : ""}`}
            onClick={() => onIssue(canonical!)}
            aria-label={translate("查看 {0} {1}，{2}", [
              issue.data.identifier || id,
              issue.data.title,
              statusText[issue.data.status] || issue.data.status,
            ])}
          >
            {activity.working && (
              <span className="tool-border-beam" aria-hidden="true">
                <i />
              </span>
            )}
            <span
              className="compact-issue-status"
              title={statusText[issue.data.status] || issue.data.status}
            >
              <Icon
                name={
                  activity.blocked
                    ? "alert"
                    : issue.data.status === "done"
                      ? "success"
                      : "file"
                }
                size={14}
              />
            </span>
            <span className="compact-issue-key">
              {issue.data.identifier || id}
            </span>
            <span className="compact-issue-title" title={issue.data.title}>
              {issue.data.title}
            </span>
            <span className="compact-issue-state">
              {statusText[issue.data.status] || issue.data.status}
            </span>
            {!!activity.agents.length && (
              <span className="compact-issue-agents">
                {activity.agents.slice(0, 3).map((agentID) => {
                  const agent = ctx.agents.find((a) => a.id === agentID);
                  const working = activity.workers.includes(agentID);
                  const name = agent?.name || translate("智能体信息暂不可用");
                  return (
                    <span
                      key={agentID}
                      className={`compact-issue-agent ${working ? "is-working" : ""}`}
                      title={name}
                      aria-label={`${name}${working ? translate("，正在处理此事项") : translate("，负责人")}`}
                    >
                      <AgentAvatar
                        agent={agent}
                        agentID={agentID}
                        size="small"
                      />
                      <span role="tooltip" className="compact-agent-tooltip">
                        {name}
                      </span>
                    </span>
                  );
                })}
                {activity.agents.length > 3 && (
                  <small
                    title={activity.agents
                      .map(
                        (id) =>
                          ctx.agents.find((a) => a.id === id)?.name ||
                          translate("智能体"),
                      )
                      .join("、")}
                  >
                    +{activity.agents.length - 3}
                  </small>
                )}
              </span>
            )}
          </button>
          {(issue.error || runs.error) && (
            <small className="compact-issue-error">
              {issue.error
                ? translate("事项更新失败，显示上次读取的信息")
                : translate("执行状态暂不可用")}{" "}
              <button type="button" onClick={() => setRevision((v) => v + 1)}>
                {translate("重试")}
              </button>
            </small>
          )}
        </>
      ) : issue.error ? (
        <div className="reference-error">
          <span>
            {id} {translate("· 无法读取 Issue")}
          </span>
          <small>{issue.error}</small>
          <button type="button" onClick={() => setRevision((v) => v + 1)}>
            {translate("重新读取")}
          </button>
        </div>
      ) : (
        <div className="compact-issue-placeholder">
          {id} {translate("· 正在读取事项…")}
        </div>
      )}
    </div>
  );
}
type RelatedIssuesProps = {
  compact?: boolean;
  ids: string[];
  ctx: AppContext;
  onIssue: (id: string) => void;
  onLogs?: (id: string) => void;
};
export function RelatedIssues(props: RelatedIssuesProps) {
  // Keep resolved aliases across polling and streamed reply updates, but never
  // share them between accounts or workspaces.
  return (
    <RelatedIssuesList
      key={managementKey(props.ctx.management.client.context, "related-issues")}
      {...props}
    />
  );
}
function RelatedIssuesList({
  compact = false,
  ids,
  ctx,
  onIssue,
  onLogs,
}: RelatedIssuesProps) {
  const [open, setOpen] = useState(compact);
  const [shown, setShown] = useState(3);
  const [aliases, setAliases] = useState<IssueAliases>({});
  const onResolve = useCallback((reference: string, issue: Issue) => {
    setAliases((previous) => resolveIssueReference(previous, reference, issue));
  }, []);
  const references = uniqueIssueReferences(ids, aliases);
  if (!references.length) return null;
  return (
    <details
      open={open}
      className={`related-issues issue-result-cards ${compact ? "compact-issue-list" : ""}`}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        {translate("相关事项（")}
        {references.length}）
      </summary>
      {open && (
        <>
          {(compact ? references.slice(0, shown) : references).map((id) =>
            compact ? (
              <CompactIssueCard
                key={id}
                ctx={ctx}
                id={id}
                onIssue={onIssue}
                onResolve={onResolve}
              />
            ) : (
              <NativeIssueCard
                key={id}
                ctx={ctx}
                id={id}
                onIssue={onIssue}
                onLogs={onLogs}
                onResolve={onResolve}
              />
            ),
          )}
          {compact && shown < references.length && (
            <button
              type="button"
              className="compact-issues-more"
              onClick={() => setShown((v) => v + 3)}
            >
              {translate("再显示")}
              {Math.min(3, references.length - shown)} {translate("个事项")}{" "}
              <span>
                {translate("（剩余")}
                {references.length - shown} {translate("个）")}
              </span>
              <Icon name="down" size={14} />
            </button>
          )}
        </>
      )}
    </details>
  );
}

interface NativeTask {
  id: string;
  agent_id: string;
  status: string;
  issue_id?: string;
  created_at: string;
  chat_session_id?: string;
  usage?: unknown;
  started_at?: string;
  completed_at?: string;
  error?: string;
}

function TokenSpeed({ speed, label }: { speed: number | null; label: string }) {
  const formatted = formatGenerationSpeed(speed);
  return (
    <span
      className="tool-token-speed"
      data-speed-estimated={false}
      data-speed-label={label}
      data-speed-baseline={speed ?? undefined}
      title={translate(
        "{0}：真实输出 Token ÷ 实际生成秒数，不含工具执行和首 Token 等待；仅在收到真实用量时更新；等待新用量时显示已确认的阶段均速，无有效数据时显示未知。",
        [label],
      )}
      aria-label={translate("生成速度：{0} toks/s", [formatted])}
    >
      <Icon name="gauge" size={14} />
      <span>{formatted} toks/s</span>
    </span>
  );
}

export function ToolActivity({
  rows,
  run,
  elapsed,
  speed = null,
  speedLabel = translate("均速"),
  showSpeed = true,
}: {
  rows: TaskLog[];
  run?: ActivityRun;
  elapsed?: number;
  speed?: number | null;
  speedLabel?: string;
  showSpeed?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(Date.now);
  const preview = useRef<HTMLDivElement>(null);
  const active = isActiveRun(run?.status);
  const { entries, steps, latest } = toolActivity(rows);
  const sizing = useToolCardSize(entries.length > 0, expanded);
  const wasActive = useRef(active);
  useEffect(() => {
    if (wasActive.current && !active) setExpanded(false);
    wasActive.current = active;
  }, [active]);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  useEffect(() => {
    if (!expanded && preview.current)
      preview.current.scrollTop = preview.current.scrollHeight;
  }, [entries.at(-1)?.seq, expanded]);
  const state = active
    ? translate("运行中")
    : statusText[run?.status || ""] || translate("状态待同步");
  const duration = activityDuration(run, now, elapsed);
  if (!entries.length) return null;
  return (
    <section
      ref={sizing.ref}
      style={sizing.style}
      className={`tool-activity ${active || expanded ? "has-tool-window" : ""} ${active ? "is-running" : "is-settled"} ${expanded ? "is-expanded" : "is-collapsed"}`}
      aria-label={translate("工具调用")}
    >
      {active && (
        <span className="tool-border-beam" aria-hidden="true">
          <i />
        </span>
      )}
      <button
        className="tool-activity-toggle"
        aria-expanded={expanded}
        aria-label={translate("工具调用，{0}，{1}步，{2}{3}", [
          state,
          steps,
          duration,
          showSpeed ? `，生成速度 ${formatGenerationSpeed(speed)} toks/s` : "",
        ])}
        onClick={() => setExpanded((v) => !v)}
      >
        <Icon name={active ? "loader" : "terminal"} size={15} />
        {active && (
          <strong className="tool-activity-label">
            {steps ? translate("工具调用") : translate("操作记录")}
          </strong>
        )}
        <span className="tool-step-count">
          <span className="tool-metric-value">{steps}</span> {translate("步")}
        </span>
        {(active ||
          !["completed", "succeeded"].includes(run?.status || "")) && (
          <span className="tool-run-state">{state}</span>
        )}
        <time>
          ·{" "}
          {duration.split(/(\d+)/).map((part, index) =>
            /^\d+$/.test(part) ? (
              <span className="tool-metric-value" key={index}>
                {part}
              </span>
            ) : (
              part
            ),
          )}
        </time>
        {showSpeed && <TokenSpeed speed={speed} label={speedLabel} />}
        <Icon name={expanded ? "down" : "right"} size={14} />
      </button>
      {(active || expanded) && (
        <div
          className={`tool-command-window ${expanded ? "expanded" : ""}`}
          ref={preview}
          aria-label={
            expanded ? translate("全部工具记录") : translate("最新三条工具记录")
          }
        >
          {(expanded ? entries : latest).map((l) =>
            expanded ? (
              <details className="tool-entry" key={l.seq}>
                <summary>
                  <span>{activitySummary(l)}</span>
                </summary>
                <pre>
                  {l.type === "tool_use"
                    ? JSON.stringify(l.input || {}, null, 2)
                    : l.output || l.content || translate("暂无内容")}
                </pre>
                {l.output_truncated && (
                  <small>{translate("上游日志已截断")}</small>
                )}
              </details>
            ) : (
              <div
                className={`tool-command-line ${l.type === "error" ? "has-error" : ""}`}
                key={l.seq}
              >
                <code>{activitySummary(l)}</code>
              </div>
            ),
          )}
        </div>
      )}
      {expanded && (
        <div className="tool-activity-footer">
          <span>
            {translate("共")}
            {entries.length} {translate("条记录")}
          </span>
        </div>
      )}
      {expanded && run?.error && <p className="inline-error">{run.error}</p>}
      {(active || expanded) && sizing.handles}
    </section>
  );
}
export function ReplyTimeline({
  rows,
  savedText,
  replying,
  run,
  settledAt,
  renderText,
  stableFinalKey,
  speedActive,
}: {
  rows: TaskLog[];
  savedText?: string;
  replying: boolean;
  run?: ActivityRun;
  settledAt?: string;
  stableFinalKey?: string;
  speedActive?: boolean;
  renderText: (text: string) => ReactNode;
}) {
  const segments = replySegments(rows, savedText);
  const metricRows = rows.filter((row) => row.type === "generation_metrics");
  const measured = generationPresentation(
    metricRows,
    speedActive ?? (replying || isActiveRun(run?.status)),
  );
  const lastTextKey = [...segments]
    .reverse()
    .find((s) => s.kind === "text")?.key;
  const lastToolsKey = [...segments]
    .reverse()
    .find(
      (s) => s.kind === "tools" && toolActivity(s.rows).entries.length,
    )?.key;
  const lastSegment = segments.at(-1);
  return (
    <div className="reply-timeline">
      {segments.map((segment, i) =>
        segment.kind === "tools" ? (
          <ToolActivity
            key={segment.key}
            rows={segment.rows}
            showSpeed={segment.key === lastToolsKey}
            speed={measured.speed}
            speedLabel={measured.label}
            run={toolSegmentRun(
              segment,
              segments[i + 1],
              replying,
              run,
              settledAt,
              segment.key === lastToolsKey,
            )}
          />
        ) : (
          <div
            key={
              segment.kind === "text" && segment.key === lastTextKey
                ? stableFinalKey || segment.key
                : segment.key
            }
            className={
              segment.kind === "error" ? "reply-error" : "reply-feedback"
            }
          >
            {renderText(segment.content)}
          </div>
        ),
      )}
      {lastTextKey && !lastToolsKey && metricRows.length > 0 && (
        <small className="reply-token-usage reply-token-speed">
          <TokenSpeed speed={measured.speed} label={measured.label} />
        </small>
      )}
      {replying && lastSegment?.kind !== "tools" && (
        <ReplyTyping
          label={
            lastSegment?.kind === "text"
              ? translate("正在回复")
              : run?.status === "queued"
                ? translate("排队中")
                : translate("思考中")
          }
        />
      )}
    </div>
  );
}
export function ReplyTyping({ label }: { label: string }) {
  return (
    <div className="reply-typing" role="status">
      <span className="thinking-dots" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span>{label}</span>
    </div>
  );
}

export function NativeChatReply({
  compactIssues = false,
  ctx,
  task,
  agent,
  messages,
  liveRows,
  pending,
  renderText,
  onIssue,
}: {
  ctx: AppContext;
  task?: string;
  agent?: string;
  messages: ChatMessage[];
  liveRows?: TaskLog[];
  pending?: PendingTask;
  renderText: (text: string) => ReactNode;
  onIssue?: (id: string) => void;
  compactIssues?: boolean;
}) {
  const { ref, visible } = useViewport();
  const [revision, setRevision] = useState(0);
  const [logRequested, setLogRequested] = useState(false);
  const pageVisible = usePageVisible();
  const replying = !!pending?.task_id && messages.length === 0;
  // A group turn can deliver native text before its snapshot advances from
  // dispatched to running. Start reading metrics as soon as it has a task.
  const active =
    isActiveRun(pending?.status) ||
    (!!pending?.task_id && pending.status === "dispatched");
  const reading =
    !!pending?.task_id &&
    !["completed", "failed", "cancelled"].includes(pending.status || "");
  const previousActive = useRef(reading);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (previousActive.current && !reading) {
      // An observed live reply gets one bounded final repair for late usage or
      // final tool results, rather than polling every old reply indefinitely.
      setLogRequested(true);
      timer = setTimeout(() => setRevision((value) => value + 1), 2000);
    }
    previousActive.current = reading;
    return () => clearTimeout(timer);
  }, [reading]);
  const metrics = useTaskMetrics(
    cachePrincipal(ctx.management.client.context),
    ctx.workspace.id,
    visible && pageVisible && active ? task : undefined,
  );
  const logs = useNative<TaskLog[]>(
    task ? `/api/tasks/${task}/messages` : null,
    ctx,
    task
      ? readTaskMessages.peek(
          cachePrincipal(ctx.management.client.context),
          ctx.workspace.id,
          task,
        )
      : [],
    revision,
    (signal) =>
      readTaskMessages(
        cachePrincipal(ctx.management.client.context),
        ctx.workspace.id,
        task!,
        signal,
        reading ? "foreground" : "background",
      ),
    undefined,
    reading ? TASK_MESSAGE_POLL_MS : 0,
    visible && (reading || logRequested),
  );
  // Local metrics are replacement snapshots from the reader. A parent's older
  // log cache must not override a fresh sample or restore a vanished one.
  const unavailable = logs.accessDenied === true;
  const transcript = unavailable
    ? []
    : mergeReplyRows(
        withMetricSnapshot(logs.data || [], metrics),
        liveRows || [],
        task,
      );
  const hasTools = toolActivity(transcript).entries.length > 0;
  const showUsage = !!(
    task &&
    messages.length &&
    !active &&
    !unavailable &&
    !metrics.revoked
  );
  const taskEndpoint =
    task && agent && (hasTools || showUsage)
      ? chatTaskUsageEndpoint(agent)
      : null;
  const tasks = useNative<NativeTask[]>(
    taskEndpoint,
    ctx,
    [],
    revision,
    undefined,
    undefined,
    active ? 15000 : 0,
    visible && (active || logRequested || showUsage),
  );
  const latestMessage = messages.at(-1);
  const recentRun = tasks.data.find((t) => t.id === task);
  const oldest = tasks.data.at(-1);
  const lookupOlder =
    showUsage &&
    taskEndpoint &&
    !tasks.error &&
    !recentRun &&
    oldest &&
    tasks.data.length >= chatTaskPageSize;
  const older = useNative<NativeTask | null>(
    lookupOlder ? taskEndpoint + "#" + task : null,
    ctx,
    null,
    revision,
    (signal) =>
      readOlderChatTask(
        (path) =>
          api<NativeTask[]>(path, ctx.workspace.id, {
            signal,
            requestPriority: "background",
          }),
        taskEndpoint!,
        task!,
        oldest!,
        latestMessage!.created_at,
      ),
    undefined,
    0,
    visible,
  );
  const nativeRun = recentRun || older.data || undefined;
  const run = replying ? { ...nativeRun, status: pending?.status } : nativeRun;
  const replySession = latestMessage?.chat_session_id;
  const tokens =
    showUsage &&
    nativeRun?.agent_id === agent &&
    (!replySession || nativeRun?.chat_session_id === replySession)
      ? replyTokenTotals(nativeRun?.usage)
      : null;
  // The compatibility gateway appends scoped metrics independently of the
  // native cursor. Load them for visible history without reopening its logs.
  const settledMetrics = useNative<TaskLog[]>(
    showUsage &&
      !logRequested &&
      !transcript.some((row) => row.type === "generation_metrics")
      ? `/api/tasks/${task}/messages?since=2147483647`
      : null,
    ctx,
    [],
    0,
    undefined,
    undefined,
    0,
    visible && !!tokens,
  );
  const rows = settledMetrics.data.length
    ? [
        ...transcript,
        ...settledMetrics.data.filter(
          (row) => row.type === "generation_metrics",
        ),
      ]
    : transcript;
  const savedText = messages.map((m) => m.content).join("\n\n");
  const startedWithSavedText = useRef(false);
  if (savedText && !rows.length) startedWithSavedText.current = true;
  return (
    <div
      ref={ref}
      className="native-chat-reply"
      data-reply-source={task || messages[0]?.id}
      data-metric-transport={metrics.connected ? "push" : "poll"}
    >
      <ReplyTimeline
        rows={rows}
        savedText={savedText}
        stableFinalKey={startedWithSavedText.current ? "text:saved" : undefined}
        replying={replying && !unavailable}
        speedActive={active}
        run={run}
        settledAt={messages.at(-1)?.created_at}
        renderText={renderText}
      />
      {tokens && (
        <small
          className="reply-token-usage"
          aria-label={translate("本次 Token")}
        >
          <span>
            {translate("本次 Token")}{" "}
            <TokenCount value={usageTotal(tokens)} unit="exact" />
          </span>
          <span>
            {translate("输入")}{" "}
            <TokenCount value={tokens.input_tokens} unit="exact" />
          </span>
          <span>
            {translate("输出")}{" "}
            <TokenCount value={tokens.output_tokens} unit="exact" />
          </span>
          <span>
            {translate("缓存读取")}{" "}
            <TokenCount value={tokens.cache_read_tokens} unit="exact" />
          </span>
          {tokens.cache_write_tokens > 0 && (
            <span>
              {translate("缓存写入")}{" "}
              <TokenCount value={tokens.cache_write_tokens} unit="exact" />
            </span>
          )}
        </small>
      )}
      {task && !active && !logRequested && (
        <button
          className="blue-text reply-log-load"
          onClick={() => setLogRequested(true)}
        >
          {translate("查看执行记录")}
        </button>
      )}
      {onIssue && (
        <RelatedIssues
          compact={compactIssues}
          ids={replyIssueReferences(
            rows,
            savedText,
            active,
            compactIssues ? 100 : 3,
          )}
          ctx={ctx}
          onIssue={onIssue}
        />
      )}
      {messages.some((m) => m.message_kind === "no_response") &&
        !savedText.trim() && (
          <p className="reply-notice">{translate("这次没有文字回复。")}</p>
        )}
      {(logs.error || (hasTools && tasks.error)) && (
        <small className="reference-error">
          {translate("部分回复内容暂时无法加载")}{" "}
          <button onClick={() => setRevision((v) => v + 1)}>
            {translate("重试")}
          </button>
        </small>
      )}
    </div>
  );
}
interface Capability {
  id: string;
  name: string;
  description?: string;
  enabled?: boolean;
  transport?: string;
}
export function AgentCapabilities({
  ctx,
  agent,
}: {
  ctx: AppContext;
  agent: Agent;
}) {
  const [revision, setRevision] = useState(0);
  const detail = useNative<Agent | null>(
      `/api/agents/${agent.id}`,
      ctx,
      null,
      revision,
    ),
    skills = useNative<Capability[]>(
      `/api/agents/${agent.id}/skills`,
      ctx,
      [],
      revision,
    ),
    mcp = useNative<Capability[]>(
      `/api/agents/${agent.id}/mcp-servers`,
      ctx,
      [],
      revision,
    );
  const a = detail.data || agent;
  return (
    <>
      <section className="drawer-section">
        <h3>{translate("角色")}</h3>
        <p className="agent-role-summary">
          {a.description || translate("未填写角色简介")}
        </p>
        {a.instructions && (
          <details className="agent-instructions">
            <summary>{translate("完整角色指令")}</summary>
            <pre>{a.instructions}</pre>
          </details>
        )}
        <Button icon="arrow" onClick={() => ctx.go(`/agents/${a.id}`)}>
          {translate("查看智能体详情")}
        </Button>
      </section>
      <section className="drawer-section">
        <h3>{translate("擅长")}</h3>
        {skills.loading ? (
          <small>{translate("正在读取技能…")}</small>
        ) : skills.error && !skills.hasData ? (
          <p className="reference-error">{translate("技能读取失败")}</p>
        ) : skills.data.filter((s) => s.enabled !== false).length ? (
          <ul className="agent-capabilities">
            {skills.data
              .filter((s) => s.enabled !== false)
              .map((s) => (
                <li key={s.id}>
                  <Icon name="check" size={15} />
                  <span>{s.description || s.name}</span>
                </li>
              ))}
          </ul>
        ) : (
          <p>{translate("尚未绑定启用的技能，可在智能体配置中添加。")}</p>
        )}
      </section>
      <section className="drawer-section">
        <h3>{translate("可调用工具")}</h3>
        {mcp.loading ? (
          <small>{translate("正在读取工具绑定…")}</small>
        ) : mcp.error && !mcp.hasData ? (
          <p className="reference-error">{translate("MCP 读取失败")}</p>
        ) : mcp.data.length ? (
          mcp.data.map((m) => (
            <button
              className="context-card"
              key={m.id}
              onClick={() => ctx.go(`/tools/mcp/${m.id}`)}
            >
              <Icon name="plug" />
              <span>
                <strong>{m.name}</strong>
                <small>
                  {m.transport} {translate("· 工作区 MCP")}
                </small>
              </span>
              <Badge tone={m.enabled === false ? "" : "green"}>
                {m.enabled === false
                  ? translate("已停用")
                  : translate("已启用")}
              </Badge>
            </button>
          ))
        ) : (
          <p>
            {translate(
              "未绑定工作区 MCP；运行时原生工具可从实际执行日志查看。",
            )}
          </p>
        )}
        {skills.data.map((s) => (
          <button
            className="context-card"
            key={s.id}
            onClick={() => ctx.go(`/tools/skills/${s.id}`)}
          >
            <Icon name="layers" />
            <span>
              <strong>{s.name}</strong>
              <small>Skill</small>
            </span>
            <Badge>
              {s.enabled === false ? translate("已停用") : translate("已启用")}
            </Badge>
          </button>
        ))}
        {skills.stale && (
          <small className="reference-error">
            {translate("技能更新失败，当前显示上次读取的信息。")}
          </small>
        )}
        {mcp.stale && (
          <small className="reference-error">
            {translate("工具绑定更新失败，当前显示上次读取的信息。")}
          </small>
        )}
        {detail.error && (
          <small className="reference-error">
            {translate("角色资料更新失败，请重试读取。")}
          </small>
        )}
        <small>{translate("绑定和启用状态不代表工具连接测试通过。")}</small>
        {[detail.error, skills.error, mcp.error].some(Boolean) && (
          <Button onClick={() => setRevision((v) => v + 1)}>
            {translate("重新读取能力")}
          </Button>
        )}
      </section>
    </>
  );
}
