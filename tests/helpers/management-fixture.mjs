import { createServer } from "node:http";

export const W = "11111111-1111-4111-8111-111111111111";
export const A = "22222222-2222-4222-8222-222222222222";
export const I = "33333333-3333-4333-8333-333333333333";
export const stamp = "2026-11-05T01:00:00Z";
export const listen = (server) =>
  new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${server.address().port}`),
    ),
  );
export const close = (server) =>
  new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  });
const send = (res, status, data, headers = {}) => {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(data));
};

export function nativeFixture() {
  const state = {
    calls: [],
    writes: [],
    executions: 0,
    fault: "",
    denied: false,
    expired: false,
    totalUnknown: false,
    repeated: false,
    commentTruncated: false,
    stalled: false,
    version: "v0.4.29",
    bindings: { skills: [], "mcp-servers": [] },
    library: [
      {
        id: "55555555-5555-4555-8555-555555555555",
        name: "Fixture tool",
        secret: "must-never-escape",
      },
    ],
    runtimes: null,
    agents: [
      {
        id: A,
        workspace_id: W,
        name: "Fixture Agent",
        description: "Agent profile",
        instructions: "Initial instructions",
        runtime_id: "native-runtime",
        owner_id: "same:user",
        permission_mode: "private",
        model: "native-model",
        max_concurrent_tasks: 6,
        secret: "must-never-escape",
      },
    ],
    projects: [
      {
        id: "44444444-4444-4444-8444-444444444444",
        workspace_id: W,
        title: "Fixture Project",
        description: "Read-only project",
        status: "active",
        issue_count: 3,
        done_count: 1,
        updated_at: stamp,
        secret: "must-never-escape",
      },
    ],
    comments: [],
    issues: [
      {
        id: I,
        workspace_id: W,
        title: "管理合同验证",
        description: "普通管理操作",
        status: "backlog",
        priority: "medium",
        created_at: stamp,
        updated_at: stamp,
      },
    ],
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture.local");
    state.calls.push({
      path: url.pathname,
      query: url.search,
      method: req.method,
      auth: req.headers.authorization,
      scope: req.headers["x-workspace-id"],
    });
    if (url.pathname === "/api/config")
      return send(res, 200, { server_version: state.version });
    if (url.pathname === "/api/me")
      return state.expired
        ? send(res, 401, { error: "expired" })
        : send(res, 200, { id: "same:user", name: "Test member" });
    if (state.expired) return send(res, 401, { error: "expired" });
    if (url.pathname === "/api/workspaces")
      return send(
        res,
        200,
        state.denied ? [] : [{ id: W, name: "合同测试", slug: "fixture" }],
      );
    if (url.pathname === "/api/issue-statuses")
      return send(
        res,
        200,
        state.issueStatuses ?? [
          "backlog",
          "todo",
          "in_progress",
          "in_review",
          "done",
          "blocked",
          "cancelled",
          "custom-ready",
        ].map((key) => ({ key, name: key })),
      );
    if (url.pathname.endsWith("/members"))
      return send(res, 200, [{ user_id: "same:user", name: "Test member" }]);
    if (url.pathname === "/api/agents" && req.method === "GET")
      return send(res, 200, state.agents);
    const agent = state.agents.find(
      (a) =>
        url.pathname === `/api/agents/${a.id}` ||
        url.pathname.startsWith(`/api/agents/${a.id}/`),
    );
    if (agent && req.method === "GET") {
      if (url.pathname.endsWith("/tasks")) return send(res, 200, []);
      if (
        url.pathname.endsWith("/skills") ||
        url.pathname.endsWith("/mcp-servers")
      )
        return send(
          res,
          200,
          state.bindings[
            url.pathname.endsWith("/skills") ? "skills" : "mcp-servers"
          ],
        );
      return send(res, 200, agent);
    }
    if (url.pathname === "/api/projects") {
      const offset = Number(url.searchParams.get("offset") || 0);
      return send(res, 200, {
        projects: state.projects.slice(offset, offset + 100),
        total: state.projects.length,
      });
    }
    const project = state.projects.find(
      (p) => url.pathname === `/api/projects/${p.id}`,
    );
    if (project) return send(res, 200, project);
    if (
      url.pathname === "/api/skills" ||
      url.pathname === `/api/workspaces/${W}/mcp-servers`
    )
      return send(res, 200, state.library);
    if (url.pathname === "/api/squads")
      return send(res, 200, [{ id: "squad", name: "Squad", leader_id: A }]);
    if (url.pathname === "/api/runtimes")
      return state.runtimes
        ? send(res, 200, state.runtimes)
        : send(res, 503, { error: "no runtime" });
    if (url.pathname === "/api/issues" && req.method === "GET") {
      const offset = Number(url.searchParams.get("offset"));
      const matching = state.issues.filter(
        (i) =>
          (!url.searchParams.get("status") ||
            i.status === url.searchParams.get("status")) &&
          (!url.searchParams.get("q") ||
            i.title.includes(url.searchParams.get("q"))),
      );
      return send(res, 200, {
        issues: matching.slice(
          state.repeated ? 0 : offset,
          (state.repeated ? 0 : offset) + 50,
        ),
        ...(state.totalUnknown ? {} : { total: matching.length }),
      });
    }
    const issue = state.issues.find(
      (i) =>
        url.pathname === `/api/issues/${i.id}` ||
        (req.method === "GET" &&
          url.pathname === `/api/issues/${i.identifier}`) ||
        url.pathname === `/api/issues/${i.id}/comments`,
    );
    if (req.method === "GET") {
      if (url.pathname.endsWith("/comments") && issue) {
        const headers = state.stalled
          ? {
              "X-Multica-Next-Before": stamp,
              "X-Multica-Next-Before-Id": "comment",
            }
          : {};
        if (state.commentTruncated) headers["X-Comments-Truncated"] = "true";
        return send(res, 200, state.comments, headers);
      }
      return issue
        ? send(res, 200, issue)
        : send(res, 404, { error: "not found" });
    }
    let text = "";
    for await (const chunk of req) text += chunk;
    const data = JSON.parse(text || "{}");
    state.writes.push({ path: url.pathname, data });
    let result;
    const binding = url.pathname.match(
      /\/agents\/[^/]+\/(skills|mcp-servers)(?:\/([^/]+))?(?:\/enabled)?$/,
    );
    if (agent && binding) {
      const kind = binding[1],
        itemId = data.skill_ids?.[0] || data.server_id || binding[2];
      if (req.method === "DELETE")
        state.bindings[kind] = state.bindings[kind].filter(
          (r) => r.id !== itemId,
        );
      else if (req.method === "PUT")
        Object.assign(
          state.bindings[kind].find((r) => r.id === itemId),
          { enabled: data.enabled },
        );
      else if (!state.bindings[kind].some((r) => r.id === itemId))
        state.bindings[kind].push({
          ...state.library.find((r) => r.id === itemId),
          enabled: true,
        });
      result = state.bindings[kind];
    } else if (url.pathname === "/api/agents" && req.method === "POST") {
      result = {
        id: `created-agent-${state.writes.length}`,
        workspace_id: W,
        owner_id: "same:user",
        status: "idle",
        ...data,
      };
      state.agents.push(result);
    } else if (agent && req.method === "PUT") {
      Object.assign(agent, data);
      result = agent;
    } else if (agent && /\/(archive|restore)$/.test(url.pathname)) {
      agent.archived_at = url.pathname.endsWith("/archive") ? stamp : null;
      result = agent;
    } else if (url.pathname === "/api/issues" && req.method === "POST") {
      result = {
        id: `created-${state.writes.length}`,
        workspace_id: W,
        ...data,
        created_at: stamp,
        updated_at: stamp,
      };
      state.issues.unshift(result);
    } else if (issue && url.pathname.endsWith("/comments")) {
      result = {
        id: `comment-${state.writes.length}`,
        content: data.content,
        author_id: "same:user",
        author_type: "member",
        created_at: stamp,
      };
      state.comments.push(result);
      if (issue.assignee_id === A && !data.suppress_agent_ids?.includes(A))
        state.executions++;
    } else if (issue) {
      Object.assign(issue, data);
      result = issue;
      if (issue.assignee_id === A && !data.suppress_run) state.executions++;
    } else return send(res, 404, { error: "not found" });
    if (state.fault === "lost" || state.fault === "cancelled")
      return res.destroy();
    if (state.fault === "5xx") return send(res, 503, { error: "after commit" });
    if (state.fault === "malformed") {
      res.writeHead(200);
      return res.end("{invalid");
    }
    if (state.fault === "wrong-shape") return send(res, 200, { ok: true });
    return send(res, 200, result);
  });
  return { state, server };
}

// A deliberately different minimal backend: opaque IDs, no Runtime/chat/events,
// no native routes, unknown totals. It exercises the same application UI/contract.
export class MinimalManagementProvider {
  capabilities = Object.fromEntries(
    [
      "issues.list",
      "issues.get",
      "issues.options",
      "issues.create",
      "issues.update",
      "comments.list",
      "comments.add",
      "issues.preventExecution",
      "comments.preventExecution",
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
    ].map((op) => [op, { available: true }]),
  );
  issues = new Map();
  comments = [];
  constructor() {
    this.issues.set("opaque:issue/id", {
      id: "opaque:issue/id",
      title: "无 Runtime 的管理页面",
      description: "最小第二后端",
      status: "ready",
      priority: "normal",
      assignee: null,
      projectId: "opaque:project/id",
      createdAt: stamp,
      updatedAt: stamp,
    });
  }
  agents = new Map([
    [
      "opaque:agent/id",
      {
        id: "opaque:agent/id",
        name: "Portable Agent",
        description: "No runtime",
        instructions: "Initial instructions",
        status: "available",
        archivedAt: null,
        ownerId: null,
        avatarUrl: null,
      },
    ],
  ]);
  projects = new Map([
    [
      "opaque:project/id",
      {
        id: "opaque:project/id",
        title: "Portable Project",
        description: "Read-only project",
        status: "active",
        priority: null,
        issueCount: null,
        doneCount: null,
        resourceCount: null,
        updatedAt: stamp,
      },
    ],
  ]);
  async agentCreationForm() {
    return {
      id: "minimal-agent-v1",
      fields: [
        {
          key: "category",
          label: "Category",
          type: "select",
          required: true,
          defaultValue: "research",
          options: [{ value: "research", label: "Research" }],
        },
      ],
    };
  }
  async getAgent(ctx, id) {
    if (!this.agents.has(id))
      throw Object.assign(Error("not found"), { status: 404 });
    return { ...this.agents.get(id), ref: this.ref(ctx, "agent", id) };
  }
  async listAgents(ctx) {
    return {
      items: await Promise.all(
        [...this.agents.keys()].map((id) => this.getAgent(ctx, id)),
      ),
      total: null,
      coverage: "complete",
      continuation: null,
    };
  }
  async createAgent(ctx, profile, configuration) {
    if (
      configuration?.formId !== "minimal-agent-v1" ||
      configuration.values.category !== "research"
    )
      throw Object.assign(Error("unsupported creation fields"), {
        status: 400,
      });
    const id = `opaque:new-agent/${this.agents.size}`;
    this.agents.set(id, {
      ...profile,
      id,
      status: "available",
      archivedAt: null,
      ownerId: null,
      avatarUrl: null,
    });
    return this.committed(await this.getAgent(ctx, id), "management_only");
  }
  async updateAgent(ctx, id, profile) {
    Object.assign(this.agents.get(id), profile);
    return this.committed(await this.getAgent(ctx, id), "management_only");
  }
  async getProject(ctx, id) {
    return { ...this.projects.get(id), ref: this.ref(ctx, "project", id) };
  }
  async listProjects(ctx) {
    return {
      items: await Promise.all(
        [...this.projects.keys()].map((id) => this.getProject(ctx, id)),
      ),
      total: null,
      coverage: "complete",
      continuation: null,
    };
  }
  async scopes() {
    return [{ id: W, name: "合同测试", slug: "fixture" }];
  }
  ref(ctx, kind, id) {
    return { connectionId: ctx.connectionId, scopeId: ctx.scopeId, kind, id };
  }
  async options() {
    return {
      statuses: [
        { value: "ready", label: "Ready" },
        { value: "finished", label: "Finished" },
      ],
      priorities: [{ value: "normal", label: "Normal" }],
      assignees: [{ kind: "agent", id: A, name: "Fixture Agent" }],
      defaults: { status: "ready", priority: "normal" },
    };
  }
  async getIssue(ctx, id) {
    return { ...this.issues.get(id), ref: this.ref(ctx, "issue", id) };
  }
  async listIssues(ctx, query) {
    return {
      items: (
        await Promise.all(
          [...this.issues.keys()].map((id) => this.getIssue(ctx, id)),
        )
      ).filter(
        (i) =>
          (!query.search || i.title.includes(query.search)) &&
          (!query.status || i.status === query.status) &&
          (!query.projectId || i.projectId === query.projectId),
      ),
      total: null,
      coverage: "complete",
      continuation: null,
    };
  }
  async listComments(ctx, issueId) {
    return {
      items: this.comments
        .filter((c) => c.issueId === issueId)
        .map(({ issueId: _, ...c }) => ({
          ...c,
          ref: this.ref(ctx, "comment", c.id),
        })),
      total: null,
      coverage: "complete",
      continuation: null,
    };
  }
  committed(value, intent) {
    return {
      outcome: "committed",
      execution: intent === "management_only" ? "not_requested" : "unverified",
      value,
    };
  }
  async createIssue(ctx, data) {
    const id = `opaque:new/${this.issues.size}`;
    this.issues.set(id, {
      ...data,
      id,
      status: "ready",
      priority: "normal",
      assignee: null,
      createdAt: stamp,
      updatedAt: stamp,
    });
    return this.committed(await this.getIssue(ctx, id), "management_only");
  }
  async updateIssue(ctx, id, patch, intent) {
    Object.assign(this.issues.get(id), patch);
    return this.committed(await this.getIssue(ctx, id), intent);
  }
  async addComment(ctx, id, content, intent) {
    const comment = {
      issueId: id,
      id: `opaque:comment/${this.comments.length}`,
      content,
      author: { kind: "member", id: ctx.principalId },
      createdAt: stamp,
    };
    this.comments.push(comment);
    return this.committed(
      { ...comment, ref: this.ref(ctx, "comment", comment.id) },
      intent,
    );
  }
}
