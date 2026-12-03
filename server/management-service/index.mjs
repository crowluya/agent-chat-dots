import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { fields, opaque, reject, ManagementError } from "./errors.mjs";

// Provider selection and credentials are constructor/session inputs, never request inputs.
export class ManagementService {
  constructor({ provider, connectionId }) {
    this.provider = provider;
    this.connectionId = opaque(connectionId);
    this.cursorKey = randomBytes(32);
  }
  identity(session) {
    return {
      connectionId: this.connectionId,
      principalId: session.user.id,
      generation: session.generation,
    };
  }
  async session(session) {
    return {
      identity: this.identity(session),
      scopes: await this.provider.scopes(session),
      capabilities: this.provider.capabilitiesFor
        ? await this.provider.capabilitiesFor(session)
        : this.provider.capabilities,
    };
  }
  require(operation, ctx) {
    const capability = (ctx?.capabilities || this.provider.capabilities)[
      operation
    ];
    if (!capability?.available)
      reject(
        capability?.reason || "当前连接不支持此操作",
        capability?.state === "unverified" ? "UNVERIFIED" : "UNSUPPORTED",
        422,
      );
  }
  cursor(binding, data) {
    if (!data) return null;
    const encoded = Buffer.from(JSON.stringify({ binding, data })).toString(
      "base64url",
    );
    return `${encoded}.${createHmac("sha256", this.cursorKey).update(encoded).digest("base64url")}`;
  }
  decodeCursor(cursor, binding) {
    if (!cursor) return null;
    if (typeof cursor !== "string" || cursor.length > 20000)
      reject("分页游标无效");
    const [encoded, signature, extra] = cursor.split(".");
    const actual = Buffer.from(signature || "", "base64url");
    const expected = createHmac("sha256", this.cursorKey)
      .update(encoded || "")
      .digest();
    if (
      extra ||
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    )
      reject("分页游标无效");
    try {
      const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString());
      if (parsed.binding !== binding)
        reject("分页游标不属于当前会话或筛选条件");
      return parsed.data;
    } catch {
      reject("分页游标无效");
    }
  }
  async context(session, scopeId, generation, isCurrent) {
    if (generation !== session.generation || !isCurrent())
      reject("会话已切换，请重新打开页面", "STALE_SESSION", 409);
    opaque(scopeId, "工作区");
    const scopes = await this.provider.scopes(session);
    if (!scopes.some((s) => s.id === scopeId))
      reject("无权访问此工作区", "FORBIDDEN", 403);
    if (!isCurrent())
      reject("会话已切换，请重新打开页面", "STALE_SESSION", 409);
    const capabilities = this.provider.capabilitiesFor
      ? await this.provider.capabilitiesFor(session)
      : this.provider.capabilities;
    return {
      ...this.identity(session),
      scopeId,
      session,
      isCurrent,
      capabilities,
      versionToken: (kind, id, value) =>
        this.cursor(
          JSON.stringify([
            this.identity(session),
            scopeId,
            "version",
            kind,
            id,
          ]),
          value,
        ),
      readVersion: (kind, id, token) =>
        this.decodeCursor(
          token,
          JSON.stringify([
            this.identity(session),
            scopeId,
            "version",
            kind,
            id,
          ]),
        ),
    };
  }
  intent(value, operation, ctx) {
    if (!["management_only", "allow_execution"].includes(value))
      reject("请指定本次修改是否允许启动 Agent");
    if (value === "management_only")
      this.require(`${operation}.preventExecution`, ctx);
    return value;
  }
  async collect(ctx, operation, load) {
    if (!(ctx.capabilities || this.provider.capabilities)[operation]?.available)
      return [];
    const found = new Map();
    let cursor = null;
    const seen = new Set();
    for (let i = 0; i < 100; i++) {
      const page = await load(cursor);
      if (!page || !Array.isArray(page.items) || page.coverage === "partial")
        reject("管理列表读取不完整，请刷新核对", "INCOMPLETE_PAGE", 502);
      for (const item of page.items) {
        if (found.has(item.id))
          reject("管理列表分页未推进", "PAGINATION_STALLED", 502);
        found.set(item.id, item);
      }
      if (!page.continuation) return [...found.values()];
      const key = JSON.stringify(page.continuation);
      if (!page.items.length || seen.has(key))
        reject("管理列表分页未推进", "PAGINATION_STALLED", 502);
      seen.add(key);
      cursor = page.continuation;
    }
    reject("管理列表超过安全读取范围，请缩小范围", "INCOMPLETE_PAGE", 502);
  }
  validateProfile(data) {
    fields(data, [
      "name",
      "description",
      "instructions",
      "instructionsVersion",
    ]);
    if (
      data.instructionsVersion !== undefined &&
      (typeof data.instructionsVersion !== "string" ||
        !data.instructionsVersion ||
        data.instructionsVersion.length > 20000)
    )
      reject("指令版本无效");
    if (
      typeof data.name !== "string" ||
      !data.name.trim() ||
      data.name.length > 100 ||
      typeof data.description !== "string" ||
      data.description.length > 255 ||
      (data.instructions !== undefined &&
        (typeof data.instructions !== "string" ||
          data.instructions.length > 100000))
    )
      reject("智能体资料无效");
  }
  async handle({
    session,
    scopeId,
    generation,
    isCurrent,
    path,
    method,
    query,
    data,
  }) {
    if (path === "/session" && method === "GET") return this.session(session);
    const ctx = await this.context(session, scopeId, generation, isCurrent);
    const require = (operation) => this.require(operation, ctx);
    const publicContext = { ...this.identity(session), scopeId };
    if (path === "/bootstrap" && method === "GET")
      return {
        context: publicContext,
        capabilities: ctx.capabilities,
        agents: await this.collect(ctx, "agents.list", (cursor) =>
          this.provider.listAgents(ctx, cursor),
        ),
        projects: await this.collect(ctx, "projects.list", (cursor) =>
          this.provider.listProjects(ctx, cursor),
        ),
      };
    if (path === "/issue-options" && method === "GET") {
      require("issues.options");
      return this.provider.options(ctx);
    }
    if (path === "/agent-creation-form" && method === "GET") {
      require("agents.creationForm");
      return this.provider.agentConfiguration
        ? this.provider.agentConfiguration.form(ctx)
        : this.provider.agentCreationForm(ctx);
    }
    const entity = path.match(/^\/(agents|projects)(?:\/([^/]+))?$/);
    if (entity) {
      const [, kind, rawID] = entity;
      const id = rawID ? opaque(decodeURIComponent(rawID)) : null;
      const operation = `${kind}.${method === "GET" ? (id ? "get" : "list") : method === "POST" && !id ? "create" : "update"}`;
      require(operation);
      if (method === "GET") {
        fields(Object.fromEntries(query), id ? [] : ["cursor"]);
        if (id)
          return kind === "agents"
            ? this.provider.getAgent(ctx, id)
            : this.provider.getProject(ctx, id);
        const binding = JSON.stringify([publicContext, operation]);
        const cursor = this.decodeCursor(query.get("cursor"), binding);
        const { continuation, ...page } =
          kind === "agents"
            ? await this.provider.listAgents(ctx, cursor)
            : await this.provider.listProjects(ctx, cursor);
        return { ...page, nextCursor: this.cursor(binding, continuation) };
      }
      if (kind === "agents" && method === "PATCH" && id) {
        const { intent, ...profile } = data || {};
        this.validateProfile(profile);
        return this.provider.updateAgent(
          ctx,
          id,
          profile,
          this.intent(intent ?? "management_only", "agents", ctx),
        );
      }
      if (kind === "agents" && method === "POST" && !id) {
        fields(data, ["profile", "configuration", "intent"]);
        this.validateProfile(data.profile);
        return this.provider.createAgent(
          ctx,
          data.profile,
          data.configuration,
          this.intent(data.intent ?? "management_only", "agents", ctx),
        );
      }
      reject("此管理操作不支持该请求方式", "METHOD_NOT_ALLOWED", 405);
    }
    const match = path.match(/^\/issues(?:\/([^/]+))?(\/comments)?$/);
    if (!match) reject("管理接口不存在", "NOT_FOUND", 404);
    const id = match[1] ? opaque(decodeURIComponent(match[1])) : null;
    const comments = !!match[2];
    if (comments && !id) reject("请选择 Issue");
    const operation = comments
      ? `comments.${method === "GET" ? "list" : "add"}`
      : `issues.${method === "GET" ? (id ? "get" : "list") : method === "POST" && !id ? "create" : "update"}`;
    require(operation);
    if (method === "GET") {
      const supported = id
        ? comments
          ? ["cursor"]
          : []
        : ["search", "status", "assignee", "projectId", "cursor"];
      const params = Object.fromEntries(query);
      fields(params, supported);
      if (params.search && params.search.length > 500) reject("搜索内容过长");
      if (params.assignee && !["human", "agent"].includes(params.assignee))
        reject("负责人筛选无效");
      if (params.status) {
        const options = await this.provider.options(ctx);
        if (!options.statuses.some((o) => o.value === params.status))
          reject("状态无效");
      }
      if (id && !comments) return this.provider.getIssue(ctx, id);
      const { cursor, ...filters } = params;
      // Order is explicit: object insertion order from caller query strings is irrelevant.
      const binding = JSON.stringify([
        publicContext,
        operation,
        id,
        filters.search || "",
        filters.status || "",
        filters.assignee || "",
        filters.projectId || "",
      ]);
      const nativeCursor = this.decodeCursor(cursor, binding);
      const { continuation, ...page } = comments
        ? await this.provider.listComments(ctx, id, nativeCursor)
        : await this.provider.listIssues(ctx, filters, nativeCursor);
      return { ...page, nextCursor: this.cursor(binding, continuation) };
    }
    if (comments && method === "POST") {
      fields(data, ["content", "intent"]);
      if (
        typeof data.content !== "string" ||
        !data.content.trim() ||
        data.content.length > 100000
      )
        reject("请输入有效评论内容");
      return this.provider.addComment(
        ctx,
        id,
        data.content,
        this.intent(data.intent, "comments", ctx),
      );
    }
    if (!id && method === "POST") {
      fields(data, ["title", "description", "projectId", "intent"]);
      if (
        typeof data.title !== "string" ||
        !data.title.trim() ||
        data.title.length > 500 ||
        typeof data.description !== "string" ||
        data.description.length > 100000
      )
        reject("Issue 标题或描述无效");
      if (data.projectId !== null) opaque(data.projectId, "项目");
      const { intent, ...input } = data;
      return this.provider.createIssue(
        ctx,
        input,
        this.intent(intent ?? "management_only", "issues", ctx),
      );
    }
    if (id && !comments && method === "PATCH") {
      fields(data, ["patch", "intent"]);
      fields(data.patch, ["status", "priority", "assignee"]);
      const intent = this.intent(data.intent, "issues", ctx);
      if (!Object.keys(data.patch).length) reject("没有可保存的修改");
      const options = await this.provider.options(ctx);
      if (
        data.patch.status !== undefined &&
        !options.statuses.some((s) => s.value === data.patch.status)
      )
        reject("状态无效");
      if (
        data.patch.priority !== undefined &&
        !options.priorities.some((p) => p.value === data.patch.priority)
      )
        reject("优先级无效");
      if (data.patch.assignee != null) {
        fields(data.patch.assignee, ["kind", "id"]);
        if (
          !options.assignees.some(
            (a) =>
              a.kind === data.patch.assignee.kind &&
              a.id === data.patch.assignee.id,
          )
        )
          reject("负责人不可访问", "FORBIDDEN", 403);
      }
      return this.provider.updateIssue(ctx, id, data.patch, intent);
    }
    throw new ManagementError(
      "METHOD_NOT_ALLOWED",
      "此管理操作不支持该请求方式",
      405,
    );
  }
}
