import { multicaEvents } from "./events.mjs";
import { MulticaAgentConfiguration } from "./agent-configuration.mjs";
import { ManagementError, reject } from "../../management-service/errors.mjs";

const enabled = { available: true };
const attachmentID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function attachments(ctx, row, parentField) {
  if (!Array.isArray(row.attachments)) return {};
  const files = new Map();
  for (const file of row.attachments) {
    if (
      !file ||
      typeof file.id !== "string" ||
      !attachmentID.test(file.id) ||
      (file.workspace_id && file.workspace_id !== ctx.scopeId) ||
      (file[parentField] && file[parentField] !== row.id) ||
      typeof file.filename !== "string" ||
      !file.filename.trim() ||
      typeof file.content_type !== "string" ||
      !Number.isSafeInteger(file.size_bytes) ||
      file.size_bytes < 0
    )
      continue;
    const id = file.id.toLowerCase();
    files.set(id, {
      id,
      filename: file.filename,
      contentType: file.content_type,
      sizeBytes: file.size_bytes,
    });
  }
  return files.size ? { attachments: [...files.values()] } : {};
}

export class MulticaManagement {
  constructor(transport) {
    this.transport = transport;
    this.agentConfiguration = new MulticaAgentConfiguration(this);
  }
  capabilities = Object.fromEntries(
    [
      "issues.list",
      "issues.get",
      "issues.create",
      "issues.update",
      "comments.list",
      "comments.add",
      "issues.options",
      "issues.preventExecution",
      "comments.preventExecution",
      "extensions.multica",
      "agents.preventExecution",
      "agents.instructions.update",
      "agents.instructions.create",
      "agents.list",
      "agents.get",
      "agents.create",
      "agents.update",
      "agents.creationForm",
      "projects.list",
      "projects.get",
      "resources.events",
      "extensions.agentConfiguration",
      "extensions.agentLifecycle",
      "extensions.agentBindings",
      "extensions.chat",
      "extensions.execution",
      "extensions.attachments",
      "extensions.groupRecord",
      "extensions.automation",
    ].map((name) => [name, enabled]),
  );
  ref(ctx, kind, id) {
    return { connectionId: ctx.connectionId, scopeId: ctx.scopeId, kind, id };
  }
  agent(ctx, row, outcome) {
    if (!row || typeof row.id !== "string" || typeof row.name !== "string")
      this.invalid(outcome);
    if (row.workspace_id && row.workspace_id !== ctx.scopeId)
      this.invalid(outcome);
    return {
      ref: this.ref(ctx, "agent", row.id),
      id: row.id,
      name: row.name,
      description: row.description || "",
      instructions: row.instructions || "",
      status: row.status || "idle",
      archivedAt: row.archived_at || null,
      ownerId: row.owner_id || null,
      avatarUrl: row.avatar_url || null,
    };
  }
  project(ctx, row) {
    if (
      !row ||
      typeof row.id !== "string" ||
      typeof row.title !== "string" ||
      (row.workspace_id && row.workspace_id !== ctx.scopeId)
    )
      this.invalid();
    const count = (value) =>
      Number.isSafeInteger(value) && value >= 0 ? value : null;
    return {
      ref: this.ref(ctx, "project", row.id),
      id: row.id,
      title: row.title,
      description: row.description || "",
      status: row.status || "",
      priority: row.priority || null,
      issueCount: count(row.issue_count),
      doneCount: count(row.done_count),
      resourceCount: count(row.resource_count),
      updatedAt: row.updated_at || "",
    };
  }
  async listAgents(ctx, cursor) {
    const rows = await this.read(ctx, "/api/agents");
    if (!Array.isArray(rows)) this.invalid();
    const offset = cursor?.offset || 0;
    return {
      items: rows.slice(offset, offset + 100).map((r) => this.agent(ctx, r)),
      total: rows.length,
      coverage: "complete",
      continuation:
        offset + 100 < rows.length ? { offset: offset + 100 } : null,
    };
  }
  async getAgent(ctx, id) {
    const agent = this.agent(
      ctx,
      await this.read(ctx, `/api/agents/${encodeURIComponent(id)}`),
    );
    if (agent.id !== id) this.invalid();
    return agent;
  }
  async listProjects(ctx, cursor) {
    const offset = cursor?.offset || 0;
    const data = await this.read(
      ctx,
      `/api/projects?limit=100&offset=${offset}`,
    );
    if (!data || !Array.isArray(data.projects) || data.projects.length > 100)
      this.invalid();
    const items = data.projects.map((r) => this.project(ctx, r));
    const signature = JSON.stringify(items.map((r) => r.id));
    if (items.length && signature === cursor?.signature) this.invalid();
    const total =
      Number.isSafeInteger(data.total) && data.total >= offset + items.length
        ? data.total
        : null;
    return {
      items,
      total,
      coverage: "complete",
      continuation:
        items.length &&
        (total === null ? items.length === 100 : offset + items.length < total)
          ? { offset: offset + items.length, signature }
          : null,
    };
  }
  async getProject(ctx, id) {
    const row = this.project(
      ctx,
      await this.read(ctx, `/api/projects/${encodeURIComponent(id)}`),
    );
    if (row.id !== id) this.invalid();
    return row;
  }
  nativeProfile(profile) {
    const { name, description, instructions } = profile;
    return {
      name,
      description,
      ...(instructions !== undefined ? { instructions } : {}),
    };
  }
  async createAgent(ctx, profile, configuration) {
    const data = await this.agentConfiguration.validate(ctx, configuration);
    return this.write(
      ctx,
      "/api/agents",
      "POST",
      { ...this.nativeProfile(profile), ...data },
      (row) => this.agent(ctx, row, "unknown"),
      "management_only",
    );
  }
  async updateAgent(ctx, id, profile) {
    await this.getAgent(ctx, id);
    return this.write(
      ctx,
      `/api/agents/${encodeURIComponent(id)}`,
      "PUT",
      this.nativeProfile(profile),
      (row) => {
        if (row?.id !== id) this.invalid("unknown");
        return this.agent(ctx, row, "unknown");
      },
      "management_only",
    );
  }
  subscribe(ctx, send, close) {
    const context = {
      connectionId: ctx.connectionId,
      principalId: ctx.principalId,
      generation: ctx.generation,
      scopeId: ctx.scopeId,
    };
    return this.transport.subscribe(
      ctx.session,
      ctx.scopeId,
      (message) => {
        if (ctx.isCurrent())
          for (const frame of multicaEvents(
            message,
            context,
            this.capabilities["extensions.multica"]?.available,
          ))
            send(frame);
      },
      close,
    );
  }
  async scopes(session) {
    const rows = await this.transport.read(session, "/api/workspaces");
    if (!Array.isArray(rows) || rows.some((r) => typeof r.id !== "string"))
      this.invalid();
    return rows.map((r) => ({
      id: r.id,
      name: r.name || r.id,
      slug: r.slug || "",
    }));
  }
  invalid(outcome = "not_submitted") {
    throw new ManagementError(
      "INVALID_RESPONSE",
      "后端响应格式异常，请刷新记录核对。",
      502,
      outcome,
    );
  }
  async read(ctx, endpoint, meta = false) {
    return this.transport.read(
      ctx.session,
      endpoint,
      undefined,
      ctx.scopeId,
      meta,
    );
  }
  issue(ctx, row, outcome) {
    if (
      !row ||
      !["id", "title", "status", "priority"].every(
        (k) => typeof row[k] === "string",
      )
    )
      this.invalid(outcome);
    if (row.workspace_id && row.workspace_id !== ctx.scopeId) {
      if (outcome === "unknown") this.invalid(outcome);
      reject("资源不属于当前工作区", "FORBIDDEN", 403);
    }
    return {
      ref: this.ref(ctx, "issue", row.id),
      id: row.id,
      identifier: row.identifier,
      title: row.title,
      description: row.description || "",
      status: row.status,
      priority: row.priority,
      assignee: row.assignee_id
        ? { kind: row.assignee_type, id: row.assignee_id }
        : null,
      projectId: row.project_id || null,
      createdAt: row.created_at || "",
      updatedAt: row.updated_at || "",
      ...attachments(ctx, row, "issue_id"),
    };
  }
  comment(ctx, row, outcome) {
    if (
      !row ||
      !["id", "content", "created_at"].every((k) => typeof row[k] === "string")
    )
      this.invalid(outcome);
    return {
      ref: this.ref(ctx, "comment", row.id),
      id: row.id,
      content: row.content,
      author: {
        kind: row.author_type || "member",
        id: row.author_id || "",
        name: row.author_name,
      },
      createdAt: row.created_at,
      ...attachments(ctx, row, "comment_id"),
    };
  }
  async options(ctx) {
    const [statusCatalog, members, agents, squads] = await Promise.all([
      this.read(ctx, "/api/issue-statuses"),
      this.read(
        ctx,
        `/api/workspaces/${encodeURIComponent(ctx.scopeId)}/members`,
      ),
      this.read(ctx, "/api/agents"),
      this.read(ctx, "/api/squads"),
    ]);
    const statuses = Array.isArray(statusCatalog)
      ? statusCatalog
      : statusCatalog?.statuses;
    if (
      ![statuses, members, agents, squads].every(Array.isArray) ||
      statuses.some(
        (s) => typeof s?.key !== "string" || typeof s.name !== "string",
      )
    )
      this.invalid();
    return {
      statuses: statuses
        .filter((s) => !s.archived_at)
        .map((s) => ({ value: s.key, label: s.name })),
      priorities: ["urgent", "high", "medium", "low", "none"].map((value) => ({
        value,
        label: value,
      })),
      assignees: [
        ...members.map((m) => ({
          kind: "member",
          id: m.user_id,
          name: m.name,
        })),
        ...agents
          .filter((a) => !a.archived_at)
          .map((a) => ({ kind: "agent", id: a.id, name: a.name })),
        ...squads
          .filter((s) => !s.archived_at)
          .map((s) => ({ kind: "squad", id: s.id, name: s.name })),
      ],
      defaults: { status: "backlog", priority: "medium" },
    };
  }
  async getIssue(ctx, id) {
    const issue = this.issue(
      ctx,
      await this.read(ctx, `/api/issues/${encodeURIComponent(id)}`),
    );
    if (issue.id !== id && issue.identifier !== id) this.invalid();
    return issue;
  }
  async listIssues(ctx, query, cursor) {
    const offset = cursor?.offset || 0;
    if (!Number.isSafeInteger(offset) || offset < 0) reject("分页游标无效");
    const params = new URLSearchParams({
      limit: "50",
      offset: String(offset),
      sort: "updated_at",
      direction: "desc",
    });
    if (query.search) params.set("q", query.search);
    if (query.status) params.set("status", query.status);
    if (query.projectId) params.set("project_id", query.projectId);
    if (query.assignee)
      params.set(
        "assignee_types",
        query.assignee === "human" ? "member" : "agent,squad",
      );
    const { data, headers } = await this.read(
      ctx,
      `/api/issues?${params}`,
      true,
    );
    if (!data || !Array.isArray(data.issues) || data.issues.length > 50)
      this.invalid();
    const items = data.issues.map((r) => this.issue(ctx, r));
    const signature = JSON.stringify(items.map((r) => r.id));
    if (
      items.length &&
      (signature === cursor?.signature ||
        new Set(items.map((r) => r.id)).size !== items.length)
    )
      throw new ManagementError(
        "PAGINATION_STALLED",
        "分页未推进，请刷新列表。",
        502,
      );
    const total =
      Number.isSafeInteger(data.total) && data.total >= offset + items.length
        ? data.total
        : null;
    const partial =
      headers["x-issues-truncated"] === "true" ||
      (data.total != null && total === null);
    return {
      items,
      total,
      coverage: partial ? "partial" : "complete",
      ...(partial ? { warning: "后端列表不完整，请缩小筛选范围。" } : {}),
      continuation:
        !partial &&
        items.length &&
        (total === null ? items.length === 50 : offset + items.length < total)
          ? { offset: offset + items.length, signature }
          : null,
    };
  }
  async listComments(ctx, id, cursor) {
    const issue = await this.getIssue(ctx, id);
    const params = new URLSearchParams({ recent: "30" });
    if (cursor) {
      params.set("before", cursor.time);
      params.set("before_id", cursor.id);
    }
    const { data, headers } = await this.read(
      ctx,
      `/api/issues/${encodeURIComponent(issue.id)}/comments?${params}`,
      true,
    );
    if (!Array.isArray(data)) this.invalid();
    const time = headers["x-multica-next-before"],
      nextId = headers["x-multica-next-before-id"];
    const partial = headers["x-comments-truncated"] === "true";
    if (
      !!time !== !!nextId ||
      (time &&
        (!data.length || (time === cursor?.time && nextId === cursor?.id)))
    )
      throw new ManagementError(
        "PAGINATION_STALLED",
        "评论分页未推进，请刷新核对。",
        502,
      );
    return {
      items: data.map((r) => this.comment(ctx, r)),
      total: null,
      coverage: partial ? "partial" : "complete",
      ...(partial
        ? { warning: "评论已被后端截断，请缩小读取范围后核对。" }
        : {}),
      continuation: time && !partial ? { time, id: nextId } : null,
    };
  }
  async write(ctx, endpoint, method, data, map, intent) {
    // This preflight happens before submission; a failure here is definitely not a write.
    await this.transport.verifyVersion();
    if (!ctx.isCurrent())
      reject("会话已切换，请重新打开页面", "STALE_SESSION", 409);
    let response;
    try {
      response = await this.transport.fetchNative(
        ctx.session,
        endpoint,
        {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        },
        ctx.scopeId,
      );
    } catch {
      throw new ManagementError(
        "UNKNOWN_OUTCOME",
        "连接中断，操作结果未知。请刷新记录核对，避免重复提交。",
        502,
        "unknown",
      );
    }
    // A 5xx or unreadable success can occur after commit. Never retry it.
    if (
      response.status >= 500 ||
      (response.status >= 300 && response.status < 400)
    )
      throw new ManagementError(
        "UNKNOWN_OUTCOME",
        "后端未确认写入结果。请刷新记录核对，避免重复提交。",
        502,
        "unknown",
      );
    if (!response.ok)
      throw new ManagementError(
        response.status === 401
          ? "UNAUTHENTICATED"
          : response.status === 403
            ? "FORBIDDEN"
            : "REJECTED",
        "后端拒绝了本次修改，请刷新权限和字段后重试。",
        response.status,
        "not_submitted",
      );
    let row;
    try {
      row = response.status === 204 ? null : await response.json();
    } catch {
      this.invalid("unknown");
    }
    return {
      outcome: "committed",
      execution: intent === "management_only" ? "not_requested" : "unverified",
      value: map(row),
    };
  }
  async createIssue(ctx, data) {
    // No assignee and a backlog state: native create cannot dispatch an Agent.
    if (data.projectId) {
      const project = await this.read(
        ctx,
        `/api/projects/${encodeURIComponent(data.projectId)}`,
      );
      if (
        project.id !== data.projectId ||
        (project.workspace_id && project.workspace_id !== ctx.scopeId)
      )
        reject("项目不可访问", "FORBIDDEN", 403);
    }
    return this.write(
      ctx,
      "/api/issues",
      "POST",
      {
        title: data.title,
        description: data.description,
        project_id: data.projectId,
        status: "backlog",
        priority: "medium",
        assignee_id: null,
        assignee_type: null,
      },
      (row) => this.issue(ctx, row, "unknown"),
      "management_only",
    );
  }
  async updateIssue(ctx, id, patch, intent) {
    await this.getIssue(ctx, id);
    const data = { suppress_run: intent === "management_only" };
    if (patch.status !== undefined) data.status = patch.status;
    if (patch.priority !== undefined) data.priority = patch.priority;
    if (patch.assignee !== undefined) {
      data.assignee_type = patch.assignee?.kind || null;
      data.assignee_id = patch.assignee?.id || null;
    }
    return this.write(
      ctx,
      `/api/issues/${encodeURIComponent(id)}`,
      "PUT",
      data,
      (row) => {
        if (row?.id !== id) this.invalid("unknown");
        return this.issue(ctx, row, "unknown");
      },
      intent,
    );
  }
  async addComment(ctx, id, content, intent) {
    const issue = await this.getIssue(ctx, id);
    let suppressed = [];
    if (intent === "management_only") {
      // Native suppression accepts Agent IDs, not a universal no-trigger flag.
      // Squad routing can resolve to a different leader during submission.
      // Refuse these cases rather than claiming suppression we cannot guarantee.
      if (
        issue.assignee?.kind === "squad" ||
        /mention:\/\/squad\//.test(content)
      )
        reject(
          "此评论可能触发小队，无法保证不启动 Agent。",
          "UNSUPPORTED_INTENT",
          422,
        );
      const agents = await this.read(ctx, "/api/agents");
      if (!Array.isArray(agents)) this.invalid();
      suppressed = [
        ...new Set([
          ...agents.map((a) => a.id),
          ...(issue.assignee?.kind === "agent" ? [issue.assignee.id] : []),
          ...[...content.matchAll(/mention:\/\/agent\/([0-9a-f-]{36})/gi)].map(
            (m) => m[1],
          ),
        ]),
      ];
    }
    return this.write(
      ctx,
      `/api/issues/${encodeURIComponent(id)}/comments`,
      "POST",
      {
        content,
        type: "comment",
        suppress_agent_ids: suppressed,
      },
      (row) => this.comment(ctx, row, "unknown"),
      intent,
    );
  }
}
