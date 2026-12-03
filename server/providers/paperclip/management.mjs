import { PaperclipAgentConfiguration } from "./agent-configuration.mjs";
import { ManagementError, reject } from "../../management-service/errors.mjs";
const enabled = { available: true };
const unavailable = (reason, state = "unsupported") => ({
  available: false,
  reason,
  state,
});
export class PaperclipManagement {
  constructor(transport) {
    this.transport = transport;
    this.agentConfiguration = new PaperclipAgentConfiguration();
  }
  capabilities = {
    ...Object.fromEntries(
      [
        "agents.list",
        "agents.get",
        "projects.list",
        "projects.get",
        "issues.list",
        "issues.get",
        "issues.options",
        "comments.list",
      ].map((op) => [op, enabled]),
    ),
    ...Object.fromEntries(
      [
        "agents.create",
        "agents.update",
        "agents.creationForm",
        "issues.create",
        "issues.update",
        "comments.add",
      ].map((op) => [
        op,
        unavailable("Paperclip 写入合同与部署身份尚未验证。"),
      ]),
    ),
    "agents.instructions.update": unavailable(
      "指令使用独立文件和版本控制，不能作为普通资料覆盖。",
    ),
    "issues.preventExecution": unavailable(
      "所选后端不能保证普通 Issue 修改不触发原生唤醒；请选择明确允许执行或取消。",
    ),
    "comments.preventExecution": unavailable(
      "所选后端不能保证评论不触发原生唤醒；请选择明确允许执行或取消。",
    ),
  };
  async capabilitiesFor(session) {
    let verified = false;
    try {
      verified = (await this.transport.verification(session)).writesVerified;
    } catch (e) {
      if (e.status === 401) throw e;
    }
    const caps = { ...this.capabilities };
    for (const op of [
      "agents.create",
      "agents.update",
      "agents.creationForm",
      "agents.instructions.create",
      "agents.instructions.update",
      "issues.create",
      "issues.update",
      "comments.add",
    ])
      caps[op] = verified
        ? enabled
        : unavailable(
            "Paperclip 部署版本或身份未核对，写入已关闭。",
            "unverified",
          );
    caps["agents.instructions.separateSave"] = enabled;
    caps["agents.preventExecution"] = unavailable(
      "所选后端会安排原生 Agent 生命周期工作；请选择明确允许执行或取消。",
    );
    return caps;
  }
  committed(value, map) {
    try {
      return {
        outcome: "committed",
        execution: "unverified",
        value: map(value),
      };
    } catch {
      throw new ManagementError(
        "UNKNOWN_OUTCOME",
        "Paperclip 未返回可验证的写入确认，请先刷新核对。",
        502,
        "unknown",
      );
    }
  }
  async createAgent(ctx, profile, configuration, intent) {
    if (profile.instructionsVersion !== undefined)
      reject("新建指令不能携带已有版本");
    const config = this.agentConfiguration.validate(configuration);
    return this.committed(
      await this.transport.createProcessAgent(
        ctx.session,
        ctx.scopeId,
        profile,
        config,
        intent,
        ctx.isCurrent,
      ),
      (r) => this.agent(ctx, r),
    );
  }
  async updateAgent(ctx, id, profile, intent) {
    const current = await this.transport.agent(ctx.session, ctx.scopeId, id);
    if (profile.instructions !== undefined) {
      const file = await this.transport.instructions(
        ctx.session,
        ctx.scopeId,
        id,
      );
      if (profile.instructions !== file.content) {
        if (
          profile.name !== current.name ||
          profile.description !== (current.capabilities || "")
        )
          reject("资料与指令使用独立保存，请分别修改并核对结果。");
        if (!file.editable)
          reject("此指令配置不能通过当前连接修改。", "UNSUPPORTED", 422);
        const version = profile.instructionsVersion
          ? ctx.readVersion(
              "agent-instructions",
              id,
              profile.instructionsVersion,
            )
          : null;
        if (
          !version ||
          version.path !== file.path ||
          version.revision !== file.revision
        )
          reject("指令版本已变化，请刷新后重新修改。", "CONFLICT", 409);
        const row = await this.transport.updateInstructions(
          ctx.session,
          ctx.scopeId,
          id,
          {
            path: file.path,
            content: profile.instructions,
            revision: file.revision,
          },
          intent,
          ctx.isCurrent,
        );
        return this.committed(row, (r) => {
          if (
            r.path !== file.path ||
            r.content !== profile.instructions ||
            typeof r.revision?.id !== "string"
          )
            this.invalid();
          return {
            ...this.agent(ctx, current),
            instructions: r.content,
            instructionsEditable: true,
            instructionsVersion: ctx.versionToken("agent-instructions", id, {
              path: file.path,
              revision: r.revision.id,
            }),
          };
        });
      }
    }
    return this.committed(
      await this.transport.updateAgentProfile(
        ctx.session,
        ctx.scopeId,
        id,
        { name: profile.name, description: profile.description },
        intent,
        ctx.isCurrent,
      ),
      (r) => {
        if (r.id !== id) this.invalid();
        return this.agent(ctx, r);
      },
    );
  }
  async createIssue(ctx, data, intent) {
    return this.committed(
      await this.transport.createIssue(
        ctx.session,
        ctx.scopeId,
        data,
        intent,
        ctx.isCurrent,
      ),
      (r) => this.issue(ctx, r),
    );
  }
  async updateIssue(ctx, id, patch, intent) {
    return this.committed(
      await this.transport.updateIssue(
        ctx.session,
        ctx.scopeId,
        id,
        patch,
        intent,
        ctx.isCurrent,
      ),
      (r) => {
        if (r.id !== id) this.invalid();
        return this.issue(ctx, r);
      },
    );
  }
  async addComment(ctx, id, content, intent) {
    return this.committed(
      await this.transport.addComment(
        ctx.session,
        ctx.scopeId,
        id,
        content,
        intent,
        ctx.isCurrent,
      ),
      (r) => this.comment(ctx, r, id),
    );
  }
  scopes(session) {
    return this.transport.scopes(session);
  }
  invalid() {
    throw new ManagementError(
      "INVALID_RESPONSE",
      "Paperclip 响应合同无效，请刷新并核对版本。",
      502,
    );
  }
  ref(ctx, kind, id) {
    return { connectionId: ctx.connectionId, scopeId: ctx.scopeId, kind, id };
  }
  row(ctx, row, keys) {
    if (
      !row ||
      row.companyId !== ctx.scopeId ||
      keys.some((k) => typeof row[k] !== "string" || !row[k])
    )
      this.invalid();
    return row;
  }
  agent(ctx, row) {
    this.row(ctx, row, ["id", "name", "status"]);
    return {
      ref: this.ref(ctx, "agent", row.id),
      id: row.id,
      name: row.name,
      description: typeof row.capabilities === "string" ? row.capabilities : "",
      instructions: null,
      instructionsReadReason: "指令尚未读取或当前身份无权读取。",
      status: row.status,
      archivedAt: null,
      ownerId:
        typeof row.createdByUserId === "string" ? row.createdByUserId : null,
      avatarUrl: null,
    };
  }
  project(ctx, row) {
    this.row(ctx, row, ["id", "name", "status"]);
    return {
      ref: this.ref(ctx, "project", row.id),
      id: row.id,
      title: row.name,
      description: typeof row.description === "string" ? row.description : "",
      status: row.status,
      priority: null,
      issueCount: null,
      doneCount: null,
      resourceCount: null,
      updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : "",
    };
  }
  issue(ctx, row) {
    this.row(ctx, row, ["id", "title", "status", "priority"]);
    if (row.assigneeAgentId && row.assigneeUserId) this.invalid();
    return {
      ref: this.ref(ctx, "issue", row.id),
      id: row.id,
      identifier:
        typeof row.identifier === "string" ? row.identifier : undefined,
      title: row.title,
      description: typeof row.description === "string" ? row.description : "",
      status: row.status,
      priority: row.priority,
      assignee: row.assigneeAgentId
        ? { kind: "agent", id: row.assigneeAgentId }
        : row.assigneeUserId
          ? { kind: "member", id: row.assigneeUserId }
          : null,
      projectId: row.projectId ?? null,
      createdAt: row.createdAt ?? "",
      updatedAt: row.updatedAt ?? "",
    };
  }
  comment(ctx, row, issueId) {
    this.row(ctx, row, ["id", "createdAt"]);
    if (typeof row.body !== "string") this.invalid();
    if (row.issueId !== issueId) this.invalid();
    return {
      ref: this.ref(ctx, "comment", row.id),
      id: row.id,
      content: row.body,
      author: {
        kind:
          row.authorType === "agent"
            ? "agent"
            : row.authorType === "user"
              ? "member"
              : row.authorType || "system",
        id: row.authorAgentId || row.authorUserId || "",
      },
      createdAt: row.createdAt,
    };
  }
  arrayPage(rows, cursor, map) {
    if (!Array.isArray(rows)) this.invalid();
    const offset = cursor?.offset ?? 0;
    const items = rows.slice(offset, offset + 100).map(map);
    return {
      items,
      total: null,
      coverage: "complete",
      continuation:
        offset + 100 < rows.length ? { offset: offset + 100 } : null,
    };
  }
  async listAgents(ctx, cursor) {
    return this.arrayPage(
      await this.transport.agents(ctx.session, ctx.scopeId),
      cursor,
      (r) => this.agent(ctx, r),
    );
  }
  async getAgent(ctx, id) {
    const agent = this.agent(
      ctx,
      await this.transport.agent(ctx.session, ctx.scopeId, id),
    );
    try {
      const result = await this.transport.instructions(
        ctx.session,
        ctx.scopeId,
        id,
      );
      agent.instructions = result.content;
      agent.instructionsEditable = result.editable;
      agent.instructionsVersion = ctx.versionToken("agent-instructions", id, {
        path: result.path,
        revision: result.revision,
      });
      if (result.editable) delete agent.instructionsReadReason;
      else agent.instructionsReadReason = "此指令配置不能通过当前连接修改。";
    } catch (e) {
      if (e.status === 401) throw e;
      agent.instructionsEditable = false;
      agent.instructionsReadReason =
        "指令未能读取；资料仍可查看，请刷新或核对原生文件权限。";
    }
    return agent;
  }
  async listProjects(ctx, cursor) {
    return this.arrayPage(
      await this.transport.projects(ctx.session, ctx.scopeId),
      cursor,
      (r) => this.project(ctx, r),
    );
  }
  async getProject(ctx, id) {
    return this.project(
      ctx,
      await this.transport.project(ctx.session, ctx.scopeId, id),
    );
  }
  async getIssue(ctx, id) {
    return this.issue(
      ctx,
      await this.transport.issue(ctx.session, ctx.scopeId, id),
    );
  }
  async listIssues(ctx, query, cursor) {
    const offset = cursor?.offset ?? 0,
      limit = 50;
    const rows = await this.transport.issues(ctx.session, ctx.scopeId, {
      limit,
      offset,
      ...(query.search ? { q: query.search } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.projectId ? { projectId: query.projectId } : {}),
    });
    const all = rows.map((r) => this.issue(ctx, r)),
      signature = JSON.stringify(all.map((r) => r.id));
    if (
      all.length &&
      (signature === cursor?.signature ||
        new Set(all.map((r) => r.id)).size !== all.length)
    )
      this.invalid();
    return {
      items: all.filter(
        (r) =>
          !query.assignee ||
          (query.assignee === "human"
            ? r.assignee?.kind === "member"
            : r.assignee?.kind === "agent"),
      ),
      total: null,
      coverage: "complete",
      continuation:
        rows.length === limit ? { offset: offset + limit, signature } : null,
    };
  }
  async listComments(ctx, id, cursor) {
    const rows = await this.transport.comments(ctx.session, ctx.scopeId, id, {
      limit: 50,
      ...(cursor?.after ? { after: cursor.after } : {}),
    });
    const items = rows.map((r) => this.comment(ctx, r, id));
    if (
      new Set(items.map((r) => r.id)).size !== items.length ||
      items.some((r) => r.id === cursor?.after)
    )
      this.invalid();
    return {
      items,
      total: null,
      coverage: "complete",
      continuation: items.length === 50 ? { after: items.at(-1).id } : null,
    };
  }
  async options(ctx) {
    const [agents, users] = await Promise.all([
      this.transport.agents(ctx.session, ctx.scopeId),
      this.transport.users(ctx.session, ctx.scopeId),
    ]);
    return {
      statuses: [
        "backlog",
        "todo",
        "in_progress",
        "in_review",
        "done",
        "blocked",
        "cancelled",
      ].map((value) => ({ value, label: value })),
      priorities: ["critical", "high", "medium", "low"].map((value) => ({
        value,
        label: value,
      })),
      assignees: [
        ...agents
          .filter((a) => a.status !== "terminated")
          .map((a) => ({ kind: "agent", id: a.id, name: a.name })),
        ...users.map((u) => ({
          kind: "member",
          id: u.id,
          name: u.name || u.id,
        })),
      ],
      defaults: { status: "backlog", priority: "medium" },
    };
  }
}
