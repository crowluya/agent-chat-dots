import { fields, opaque, reject } from "../../management-service/errors.mjs";

export class MulticaUIExtension {
  constructor(provider) {
    this.provider = provider;
  }
  async bootstrap(ctx) {
    const agents = await this.provider.read(ctx, "/api/agents");
    let runtimes = [];
    try {
      runtimes = await this.provider.read(ctx, "/api/runtimes");
    } catch (error) {
      if ([401, 403].includes(error.status)) throw error;
    }
    if (!Array.isArray(agents) || !Array.isArray(runtimes))
      this.provider.invalid();
    const runtimeKeys = [
      "id",
      "owner_id",
      "name",
      "custom_name",
      "provider",
      "status",
      "device_info",
      "last_seen_at",
      "runtime_mode",
      "daemon_id",
    ];
    return {
      runtimes: runtimes.map((r) =>
        Object.fromEntries(
          runtimeKeys.filter((k) => r[k] !== undefined).map((k) => [k, r[k]]),
        ),
      ),
      agents: agents.map((a) => ({
        id: a.id,
        runtime_id: a.runtime_id || "",
        runtime_bound: a.runtime_bound,
        model: a.model || "",
        max_concurrent_tasks: a.max_concurrent_tasks,
        permission_mode: a.permission_mode,
        visibility: a.visibility,
        skills: a.skills,
      })),
    };
  }
  async lifecycle(ctx, id, data) {
    fields(data, ["action"]);
    if (!["archive", "restore"].includes(data.action)) reject("归档操作无效");
    await this.provider.getAgent(ctx, id);
    return this.provider.write(
      ctx,
      `/api/agents/${encodeURIComponent(id)}/${data.action}`,
      "POST",
      {},
      (row) => {
        if (row?.id !== id) this.provider.invalid("unknown");
        return this.provider.agent(ctx, row, "unknown");
      },
      "management_only",
    );
  }
  async tasks(ctx, id) {
    await this.provider.getAgent(ctx, id);
    const rows = await this.provider.read(
      ctx,
      `/api/agents/${encodeURIComponent(id)}/tasks`,
    );
    if (!Array.isArray(rows)) this.provider.invalid();
    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      created_at: r.created_at,
      error: r.error,
    }));
  }
  async startChat(ctx, data) {
    fields(data, ["agentId", "title"]);
    opaque(data.agentId);
    if (typeof data.title !== "string" || data.title.length > 500)
      reject("会话标题无效");
    await this.provider.getAgent(ctx, data.agentId);
    return this.provider.write(
      ctx,
      "/api/chat/sessions",
      "POST",
      { agent_id: data.agentId, title: data.title },
      (row) => {
        if (
          !row ||
          typeof row.id !== "string" ||
          (row.workspace_id && row.workspace_id !== ctx.scopeId) ||
          (row.agent_id && row.agent_id !== data.agentId)
        )
          this.provider.invalid("unknown");
        return Object.fromEntries(
          [
            "id",
            "workspace_id",
            "agent_id",
            "creator_id",
            "project_id",
            "title",
            "status",
            "pinned",
            "created_at",
            "updated_at",
            "has_unread",
            "unread_count",
            "last_message",
          ]
            .filter((k) => row[k] !== undefined)
            .map((k) => [k, row[k]]),
        );
      },
      "management_only",
    );
  }
  bindingItems(rows) {
    if (!Array.isArray(rows)) this.provider.invalid();
    return rows.map((r) => ({ id: r.id, name: r.name, enabled: r.enabled }));
  }
  kind(value) {
    if (!["skills", "mcp-servers"].includes(value)) reject("工具类型无效");
    return value;
  }
  async library(ctx, kind) {
    this.kind(kind);
    return this.bindingItems(
      await this.provider.read(
        ctx,
        kind === "skills"
          ? "/api/skills"
          : `/api/workspaces/${encodeURIComponent(ctx.scopeId)}/mcp-servers`,
      ),
    );
  }
  async bindings(ctx, id, kind) {
    this.kind(kind);
    await this.provider.getAgent(ctx, id);
    return this.bindingItems(
      await this.provider.read(
        ctx,
        `/api/agents/${encodeURIComponent(id)}/${kind}`,
      ),
    );
  }
  async changeBinding(ctx, id, kind, data) {
    this.kind(kind);
    fields(data, ["action", "itemId", "enabled"]);
    opaque(data.itemId);
    if (
      !["add", "remove", "toggle"].includes(data.action) ||
      (data.action === "toggle" && typeof data.enabled !== "boolean")
    )
      reject("工具绑定修改无效");
    await this.provider.getAgent(ctx, id);
    const base = `/api/agents/${encodeURIComponent(id)}`;
    const target = `${base}/${kind}/${encodeURIComponent(data.itemId)}`;
    const endpoint =
      data.action === "add"
        ? kind === "skills"
          ? `${base}/skills/add`
          : `${base}/mcp-servers`
        : data.action === "toggle"
          ? `${target}/enabled`
          : target;
    const payload =
      data.action === "add"
        ? kind === "skills"
          ? { skill_ids: [data.itemId] }
          : { server_id: data.itemId }
        : data.action === "toggle"
          ? { enabled: data.enabled }
          : {};
    return this.provider.write(
      ctx,
      endpoint,
      data.action === "remove"
        ? "DELETE"
        : data.action === "toggle"
          ? "PUT"
          : "POST",
      payload,
      (rows) => {
        if (!Array.isArray(rows)) this.provider.invalid("unknown");
        const item = rows.find((r) => r.id === data.itemId);
        if (
          data.action === "remove"
            ? !!item
            : !item ||
              (data.action === "toggle" && item.enabled !== data.enabled)
        )
          this.provider.invalid("unknown");
        return { changed: true, itemId: data.itemId };
      },
      "management_only",
    );
  }
  async handle(ctx, path, method, data, requireCapability) {
    if (path === "/bootstrap" && method === "GET") {
      requireCapability("extensions.multica");
      return this.bootstrap(ctx);
    }
    if (path === "/chats" && method === "POST") {
      requireCapability("extensions.chat");
      return this.startChat(ctx, data);
    }
    const library = path.match(/^\/library\/(skills|mcp-servers)$/);
    if (library && method === "GET") {
      requireCapability("extensions.agentBindings");
      return this.library(ctx, library[1]);
    }
    const agent = path.match(
      /^\/agents\/([^/]+)\/(configuration|lifecycle|tasks|bindings\/(skills|mcp-servers))$/,
    );
    if (agent) {
      const id = opaque(decodeURIComponent(agent[1]));
      if (agent[2] === "configuration") {
        requireCapability("extensions.agentConfiguration");
        if (method === "GET")
          return this.provider.agentConfiguration.get(ctx, id);
        if (method === "PATCH")
          return this.provider.agentConfiguration.update(ctx, id, data);
      }
      if (agent[2] === "lifecycle" && method === "POST") {
        requireCapability("extensions.agentLifecycle");
        return this.lifecycle(ctx, id, data);
      }
      if (agent[2] === "tasks" && method === "GET") {
        requireCapability("extensions.execution");
        return this.tasks(ctx, id);
      }
      if (agent[3]) {
        requireCapability("extensions.agentBindings");
        if (method === "GET") return this.bindings(ctx, id, agent[3]);
        if (method === "POST")
          return this.changeBinding(ctx, id, agent[3], data);
      }
    }
    reject("扩展操作不存在", "NOT_FOUND", 404);
  }
}
