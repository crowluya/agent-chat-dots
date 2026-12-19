import { ManagementError } from "../../management-service/errors.mjs";

// The title also identifies executions created by another gateway, where the
// current gateway has no preparation record for their native session IDs.
const groupExecutionTitle =
  /^群执行 · [0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12} · [0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const groupExecutionSessionTitle = (groupId, preparationId) =>
  `群执行 · ${groupId} · ${preparationId}`;

export const isGroupExecutionSession = (session) =>
  typeof session?.title === "string" && groupExecutionTitle.test(session.title);

const select = (row, keys) =>
  Object.fromEntries(
    keys
      .filter((key) => row?.[key] !== undefined)
      .map((key) => [key, row[key]]),
  );
const entity = (row, keys) =>
  row && typeof row === "object" ? select(row, keys) : row;
const agent = (row) =>
  entity(row, [
    "id",
    "name",
    "description",
    "instructions",
    "status",
    "archived_at",
    "owner_id",
    "avatar_url",
    "runtime_id",
    "runtime_bound",
    "model",
    "max_concurrent_tasks",
  ]);
const issue = (row) =>
  entity(row, [
    "id",
    "identifier",
    "title",
    "description",
    "workspace_id",
    "project_id",
    "assignee_id",
    "assignee_type",
    "status",
    "priority",
    "created_at",
    "updated_at",
  ]);
const comment = (row) =>
  entity(row, [
    "id",
    "content",
    "created_at",
    "author_type",
    "author_id",
    "author_name",
    "parent_id",
    "attachments",
    "reply_count",
    "last_activity_at",
  ]);
const session = (row) =>
  entity(row, [
    "id",
    "workspace_id",
    "creator_id",
    "agent_id",
    "project_id",
    "title",
    "status",
    "created_at",
    "updated_at",
    "last_message",
  ]);
const message = (row) =>
  entity(row, [
    "id",
    "chat_session_id",
    "role",
    "content",
    "task_id",
    "created_at",
    "attachments",
    "failure_reason",
    "message_kind",
    "quick_actions",
    "elapsed_ms",
  ]);
const post = (data, method = "POST") => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(data),
});
const id = (value) => encodeURIComponent(value);
const confirmedID = (row, map) => {
  if (!row || typeof row.id !== "string" || !row.id)
    throw new ManagementError(
      "UNKNOWN_OUTCOME",
      "原生写入未返回有效确认，请先核对记录。",
      502,
      "unknown",
    );
  return map(row);
};

// Concrete Multica group/runtime operations. The native transport and headers
// never escape this port; callers cannot choose an arbitrary upstream path.
export function multicaGroupPort(read, page) {
  if (read?.protocol === "multica-group-v1") return read;
  const commentsPage = async (issueId, options = {}) => {
    const query = new URLSearchParams();
    if (options.since) query.set("since", options.since);
    if (options.rootsOnly) query.set("roots_only", "true");
    if (options.thread) {
      query.set("thread", options.thread);
      query.set("tail", String(options.tail ?? 100));
    }
    if (options.before) {
      query.set("before", options.before.time);
      query.set("before_id", options.before.id);
    }
    const endpoint = `/api/issues/${id(issueId)}/comments${query.size ? `?${query}` : ""}`;
    const result = page
      ? await page(endpoint)
      : { data: await read(endpoint), headers: {} };
    if (!Array.isArray(result.data))
      throw new ManagementError("INVALID_RESPONSE", "评论读取响应无效", 502);
    const time = result.headers?.["x-multica-next-before"],
      nextId = result.headers?.["x-multica-next-before-id"];
    if (!!time !== !!nextId)
      throw new ManagementError("INVALID_RESPONSE", "评论分页游标无效", 502);
    return {
      items: result.data.map(comment),
      coverage:
        result.headers?.["x-comments-truncated"] === "true"
          ? "partial"
          : "complete",
      next: time ? { time, id: nextId } : null,
    };
  };
  return {
    protocol: "multica-group-v1",
    agents: async () => {
      const rows = await read("/api/agents");
      return Array.isArray(rows) ? rows.map(agent) : rows;
    },
    agent: async (agentId) => agent(await read(`/api/agents/${id(agentId)}`)),
    projects: () => read("/api/projects"),
    project: (projectId) => read(`/api/projects/${id(projectId)}`),
    projectSquadIssues: (projectId, offset) =>
      read(
        `/api/issues?${new URLSearchParams({ project_id: projectId, assignee_types: "squad", limit: "100", offset: String(offset), sort: "created_at", direction: "asc" })}`,
      ),
    squad: (squadId) => read(`/api/squads/${id(squadId)}`),
    squadMembers: (squadId) => read(`/api/squads/${id(squadId)}/members`),
    runtimes: () => read("/api/runtimes"),
    issue: async (issueId) => issue(await read(`/api/issues/${id(issueId)}`)),
    findRecords: (term) =>
      read(`/api/issues/search?q=${id(term)}&limit=50&include_closed=true`),
    createRecord: async ({ title, description, projectId }) =>
      confirmedID(
        await read(
          "/api/issues",
          post({
            title,
            description,
            status: "backlog",
            priority: "none",
            project_id: projectId,
            allow_duplicate: true,
          }),
        ),
        issue,
      ),
    commentsPage,
    addRecordComment: async (
      issueId,
      { content, parentId, suppressedAgentIds },
    ) =>
      confirmedID(
        await read(
          `/api/issues/${id(issueId)}/comments`,
          post({
            content,
            parent_id: parentId,
            suppress_agent_ids: suppressedAgentIds,
          }),
        ),
        comment,
      ),
    attachmentLink: (attachment) =>
      `\n[${String(attachment.filename || attachment.id).replace(/[\[\]\n]/g, "")}](/api/attachments/${id(attachment.id)}/download)`,
    attachment: (attachmentId) => read(`/api/attachments/${id(attachmentId)}`),
    sessions: async () => {
      const rows = await read("/api/chat/sessions?status=all");
      return Array.isArray(rows) ? rows.map(session) : rows;
    },
    session: async (sessionId) =>
      session(await read(`/api/chat/sessions/${id(sessionId)}`)),
    createSession: async ({ title, agentId, projectId }) =>
      confirmedID(
        await read(
          "/api/chat/sessions",
          post({ title, agent_id: agentId, project_id: projectId }),
        ),
        session,
      ),
    pending: (sessionId) =>
      read(`/api/chat/sessions/${id(sessionId)}/pending-task`),
    messages: async (
      sessionId,
      { limit = 100, beforeCreatedAt, beforeId } = {},
    ) => {
      const query = new URLSearchParams({ limit: String(limit) });
      if (beforeCreatedAt && beforeId) {
        query.set("before_created_at", beforeCreatedAt);
        query.set("before_id", beforeId);
      }
      const row = await read(
        `/api/chat/sessions/${id(sessionId)}/messages/page?${query}`,
      );
      return {
        ...select(row, ["has_more", "next_cursor", "limit"]),
        messages: Array.isArray(row?.messages)
          ? row.messages.map(message)
          : row?.messages,
      };
    },
    send: async (sessionId, { content, attachmentIds }) => {
      const ack = await read(
        `/api/chat/sessions/${id(sessionId)}/messages`,
        post({ content, attachment_ids: attachmentIds }),
      );
      if (!ack?.task_id || !ack?.message_id)
        throw new ManagementError(
          "UNKNOWN_OUTCOME",
          "原生发送确认不完整",
          502,
          "unknown",
        );
      return select(ack, ["task_id", "message_id", "attachment_ids"]);
    },
    cancelTask: (taskId) => read(`/api/tasks/${id(taskId)}/cancel`, post({})),
    editQueuedTask: (taskId, sessionId) =>
      read(
        `/api/tasks/${id(taskId)}/cancel?${new URLSearchParams({ expected_status: "queued", chat_session_id: sessionId, queue_action: "edit" })}`,
        {
          ...post({}),
          headers: {
            "Content-Type": "application/json",
            "X-Client-Capabilities": "chat-draft-restore-v1",
          },
        },
      ),
    logs: (taskId) => read(`/api/tasks/${id(taskId)}/messages`),
    checkTaskAccess: (taskId) =>
      read(
        `/api/tasks/${id(taskId)}/messages?since=${Number.MAX_SAFE_INTEGER}`,
      ),
    restores: (sessionId) =>
      read(`/api/chat/sessions/${id(sessionId)}/draft-restores`),
    consumeRestore: (sessionId, messageId) =>
      read(
        `/api/chat/sessions/${id(sessionId)}/draft-restores/${id(messageId)}`,
        { method: "DELETE" },
      ),
    automation: (automationId) => read(`/api/autopilots/${id(automationId)}`),
    automationRuns: (automationId, offset) =>
      read(
        `/api/autopilots/${id(automationId)}/runs?limit=100&offset=${offset}`,
      ),
    projectResources: (projectId) =>
      read(`/api/projects/${id(projectId)}/resources`),
    upsertProjectResource: (projectId, type, resource, ref) =>
      read(
        `/api/projects/${id(projectId)}/resources${resource ? "/" + id(resource.id) : ""}`,
        post(
          resource
            ? { resource_ref: { ...resource.resource_ref, ...ref } }
            : { resource_type: type, resource_ref: ref },
          resource ? "PUT" : "POST",
        ),
      ),
  };
}
