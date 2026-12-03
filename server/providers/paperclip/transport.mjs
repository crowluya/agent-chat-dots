import {
  ManagementError,
  fields,
  opaque,
  reject,
} from "../../management-service/errors.mjs";
export const PAPERCLIP_SOURCE_COMMIT =
  "a0250284e368e9778ef82d2e3d98cfd224440cb6";
const segment = (value) => encodeURIComponent(opaque(value));
const invalid = () => {
  throw new ManagementError(
    "INVALID_RESPONSE",
    "Paperclip 响应合同不匹配，请核对所选官方版本。",
    502,
  );
};

// Board keys only. The upstream is trusted server configuration, never a login
// field. No implicit-local identity, agent key, ambient cookie or email matching.
// Writes use a locked source/identity preflight, explicit side-effect intent and
// concrete audited operations. An unknown response is never replayed.
export function paperclipTransport({ upstream }) {
  const target = new URL(upstream);
  if (
    !["http:", "https:"].includes(target.protocol) ||
    target.username ||
    target.password ||
    target.search ||
    target.hash ||
    target.pathname !== "/"
  )
    throw Error("Invalid Paperclip upstream origin");
  const read = async (session, path) => {
    const token = session?.token;
    if (
      typeof token !== "string" ||
      !token.trim() ||
      token.length > 8192 ||
      /[\r\n]/.test(token)
    )
      reject("需要有效的 Paperclip Board API key", "UNAUTHENTICATED", 401);
    let response;
    try {
      response = await fetch(new URL(path, target), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(30000),
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "Accept-Encoding": "identity",
        },
      });
    } catch {
      throw new ManagementError(
        "TRANSPORT_ERROR",
        "Paperclip 读取失败，请刷新重试。",
        502,
      );
    }
    if (response.status >= 300 && response.status < 400)
      throw new ManagementError(
        "UPSTREAM_REDIRECT",
        "Paperclip 返回重定向；未转送凭据。",
        502,
      );
    let data;
    try {
      data = await response.json();
    } catch {
      invalid();
    }
    if (!response.ok)
      throw new ManagementError(
        response.status === 401
          ? "UNAUTHENTICATED"
          : response.status === 403
            ? "FORBIDDEN"
            : "UPSTREAM_ERROR",
        response.status === 401
          ? "Paperclip 身份已失效，请重新登录。"
          : response.status === 403
            ? "无权访问 Paperclip 资源。"
            : "Paperclip 读取失败，请核对版本与权限。",
        response.status,
      );
    return data;
  };
  const currentUser = async (session) => {
    const result = await read(session, "/api/auth/get-session");
    const user = result?.user;
    if (
      !user ||
      typeof user.id !== "string" ||
      !user.id ||
      result.session?.userId !== user.id ||
      result.session?.id !== `paperclip:board_key:${user.id}`
    )
      reject(
        "所选连接只接受经过上游验证的 Board API key",
        "UNAUTHENTICATED",
        401,
      );
    if (session.user?.id && session.user.id !== user.id)
      reject("Paperclip 凭据身份已变化，请重新登录。", "UNAUTHENTICATED", 401);
    return {
      id: user.id,
      name: typeof user.name === "string" ? user.name : user.id,
      email: typeof user.email === "string" ? user.email : "",
      avatar_url: typeof user.image === "string" ? user.image : null,
    };
  };
  const scopes = async (session) => {
    await currentUser(session);
    const rows = await read(session, "/api/companies?scope=accessible");
    if (
      !Array.isArray(rows) ||
      rows.some(
        (r) =>
          !r || typeof r.id !== "string" || !r.id || typeof r.name !== "string",
      ) ||
      new Set(rows.map((r) => r.id)).size !== rows.length
    )
      invalid();
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      slug: typeof r.urlKey === "string" ? r.urlKey : r.id,
    }));
  };
  const authorize = async (session, companyId) => {
    opaque(companyId, "公司");
    if (!(await scopes(session)).some((s) => s.id === companyId))
      reject("无权访问该 Paperclip 公司", "FORBIDDEN", 403);
  };
  const resource = async (session, companyId, kind, id) => {
    await authorize(session, companyId);
    const row = await read(session, `/api/${kind}/${segment(id)}`);
    if (
      !row ||
      typeof row.id !== "string" ||
      row.id !== id ||
      row.companyId !== companyId
    )
      reject("Paperclip 资源不属于当前公司或响应无效", "FORBIDDEN", 403);
    return row;
  };
  const verification = async (session) => {
    await currentUser(session);
    const row = await read(session, "/api/health");
    const commit = typeof row?.commit === "string" ? row.commit : null;
    return {
      sourceCommit: PAPERCLIP_SOURCE_COMMIT,
      observedCommit: commit,
      observedVersion:
        typeof row?.serverVersion === "string"
          ? row.serverVersion
          : typeof row?.version === "string"
            ? row.version
            : null,
      sourceVerified: commit === PAPERCLIP_SOURCE_COMMIT,
      deploymentMode: row?.deploymentMode ?? null,
      writesVerified:
        commit === PAPERCLIP_SOURCE_COMMIT &&
        row?.deploymentMode === "authenticated",
    };
  };
  const submit = async (
    session,
    companyId,
    path,
    method,
    data,
    intent,
    isCurrent,
  ) => {
    if (intent !== "allow_execution")
      reject(
        "Paperclip 不能保证此写入不启动原生工作，请明确允许执行。",
        "UNSUPPORTED",
        422,
      );
    await authorize(session, companyId);
    const checked = await verification(session);
    if (!checked.writesVerified)
      reject(
        "Paperclip 部署版本或认证模式未核对，写入已关闭。",
        "UNVERIFIED",
        422,
      );
    if (typeof isCurrent !== "function" || !isCurrent())
      reject("会话已切换，请重新登录。", "STALE_SESSION", 409);
    let response;
    try {
      response = await fetch(new URL(path, target), {
        method,
        redirect: "manual",
        signal: AbortSignal.timeout(30000),
        headers: {
          Authorization: `Bearer ${session.token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(data),
      });
    } catch {
      throw new ManagementError(
        "UNKNOWN_OUTCOME",
        "Paperclip 写入确认中断，请先刷新核对，不要重复提交。",
        502,
        "unknown",
      );
    }
    if (
      response.status >= 500 ||
      (response.status >= 300 && response.status < 400) ||
      [408, 499].includes(response.status)
    )
      throw new ManagementError(
        "UNKNOWN_OUTCOME",
        "Paperclip 写入结果未知，请先刷新核对。",
        502,
        "unknown",
      );
    if (!response.ok)
      throw new ManagementError(
        "REJECTED",
        `Paperclip 拒绝本次修改（${response.status}），请刷新权限和记录后核对。`,
        response.status,
        "not_submitted",
      );
    try {
      return await response.json();
    } catch {
      throw new ManagementError(
        "UNKNOWN_OUTCOME",
        "Paperclip 成功响应无法解析，请先刷新核对。",
        502,
        "unknown",
      );
    }
  };
  return {
    currentUser,
    scopes,
    authenticate: async (data, method) => {
      if (method !== "pat")
        reject(
          "该连接使用 Board API key，不提供验证码登录",
          "UNSUPPORTED",
          422,
        );
      fields(data, ["token"]);
      return {
        token: data.token,
        user: await currentUser({ token: data.token }),
      };
    },
    verification,
    agents: async (session, companyId) => {
      await authorize(session, companyId);
      const rows = await read(
        session,
        `/api/companies/${segment(companyId)}/agents`,
      );
      if (!Array.isArray(rows) || rows.some((r) => r?.companyId !== companyId))
        invalid();
      return rows;
    },
    agent: (session, companyId, id) =>
      resource(session, companyId, "agents", id),
    updateAgentProfile: async (
      session,
      companyId,
      id,
      profile,
      intent,
      current,
    ) => {
      fields(profile, ["name", "description"]);
      await resource(session, companyId, "agents", id);
      return submit(
        session,
        companyId,
        `/api/agents/${segment(id)}`,
        "PATCH",
        { name: profile.name, capabilities: profile.description },
        intent,
        current,
      );
    },
    createProcessAgent: async (
      session,
      companyId,
      profile,
      configuration,
      intent,
      current,
    ) => {
      fields(profile, ["name", "description", "instructions"]);
      fields(configuration, ["command", "args"]);
      return submit(
        session,
        companyId,
        `/api/companies/${segment(companyId)}/agents`,
        "POST",
        {
          name: profile.name,
          capabilities: profile.description,
          role: "general",
          adapterType: "process",
          runner: "legacy",
          adapterConfig: {
            command: configuration.command,
            args: configuration.args,
          },
          ...(profile.instructions !== undefined
            ? {
                instructionsBundle: {
                  entryFile: "AGENTS.md",
                  files: { "AGENTS.md": profile.instructions },
                },
              }
            : {}),
        },
        intent,
        current,
      );
    },
    createIssue: async (session, companyId, input, intent, current) => {
      fields(input, ["title", "description", "projectId"]);
      if (input.projectId)
        await resource(session, companyId, "projects", input.projectId);
      return submit(
        session,
        companyId,
        `/api/companies/${segment(companyId)}/issues`,
        "POST",
        {
          title: input.title,
          description: input.description,
          projectId: input.projectId,
          status: "backlog",
          priority: "medium",
          assigneeAgentId: null,
          assigneeUserId: null,
        },
        intent,
        current,
      );
    },
    updateIssue: async (session, companyId, id, patch, intent, current) => {
      fields(patch, ["status", "priority", "assignee"]);
      await resource(session, companyId, "issues", id);
      const data = {};
      for (const key of ["status", "priority"])
        if (patch[key] !== undefined) data[key] = patch[key];
      if (patch.assignee !== undefined) {
        if (
          patch.assignee &&
          !["agent", "member"].includes(patch.assignee.kind)
        )
          reject("负责人类型不支持");
        data.assigneeAgentId =
          patch.assignee?.kind === "agent" ? patch.assignee.id : null;
        data.assigneeUserId =
          patch.assignee?.kind === "member" ? patch.assignee.id : null;
      }
      return submit(
        session,
        companyId,
        `/api/issues/${segment(id)}`,
        "PATCH",
        data,
        intent,
        current,
      );
    },
    addComment: async (session, companyId, id, content, intent, current) => {
      await resource(session, companyId, "issues", id);
      return submit(
        session,
        companyId,
        `/api/issues/${segment(id)}/comments`,
        "POST",
        { body: content },
        intent,
        current,
      );
    },
    updateInstructions: async (
      session,
      companyId,
      id,
      { path, content, revision },
      intent,
      current,
    ) => {
      await resource(session, companyId, "agents", id);
      return submit(
        session,
        companyId,
        `/api/agents/${segment(id)}/instructions-bundle/file`,
        "PUT",
        { path, content, baseRevisionId: revision },
        intent,
        current,
      );
    },
    users: async (session, companyId) => {
      await authorize(session, companyId);
      const result = await read(
        session,
        `/api/companies/${segment(companyId)}/user-directory`,
      );
      if (
        !Array.isArray(result?.users) ||
        result.users.some((u) => typeof u.principalId !== "string")
      )
        invalid();
      return result.users.map((u) => ({
        id: u.principalId,
        name: u.user?.name || u.principalId,
      }));
    },
    instructions: async (session, companyId, id) => {
      await resource(session, companyId, "agents", id);
      const bundle = await read(
        session,
        `/api/agents/${segment(id)}/instructions-bundle`,
      );
      if (
        bundle?.agentId !== id ||
        bundle.companyId !== companyId ||
        typeof bundle.entryFile !== "string" ||
        !bundle.entryFile ||
        /\\|\0/.test(bundle.entryFile) ||
        bundle.entryFile.startsWith("/") ||
        bundle.entryFile.split("/").includes("..")
      )
        invalid();
      const row = await read(
        session,
        `/api/agents/${segment(id)}/instructions-bundle/file?${new URLSearchParams({ path: bundle.entryFile })}`,
      );
      if (
        typeof row?.content !== "string" ||
        row.path !== bundle.entryFile ||
        row.binary ||
        row.content.length > 100000
      )
        invalid();
      return {
        content: row.content,
        revision: row.revision?.id ?? null,
        path: bundle.entryFile,
        editable:
          bundle.mode === "managed" &&
          !bundle.legacyPromptTemplateActive &&
          typeof row.revision?.id === "string" &&
          !!row.revision.id,
      };
    },
    projects: async (session, companyId) => {
      await authorize(session, companyId);
      const rows = await read(
        session,
        `/api/companies/${segment(companyId)}/projects?includeArchived=true`,
      );
      if (!Array.isArray(rows) || rows.some((r) => r?.companyId !== companyId))
        invalid();
      return rows;
    },
    project: (session, companyId, id) =>
      resource(session, companyId, "projects", id),
    issue: (session, companyId, id) =>
      resource(session, companyId, "issues", id),
    issues: async (session, companyId, query = {}) => {
      fields(query, ["q", "status", "projectId", "limit", "offset"]);
      const limit = query.limit ?? 50,
        offset = query.offset ?? 0;
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        !Number.isSafeInteger(offset) ||
        offset < 0
      )
        reject("Paperclip 分页参数无效");
      await authorize(session, companyId);
      const params = new URLSearchParams({
        limit: String(limit),
        offset: String(offset),
      });
      for (const key of ["q", "status", "projectId"])
        if (query[key] !== undefined) {
          if (typeof query[key] !== "string") reject("Paperclip 筛选参数无效");
          params.set(key, query[key]);
        }
      const rows = await read(
        session,
        `/api/companies/${segment(companyId)}/issues?${params}`,
      );
      if (
        !Array.isArray(rows) ||
        rows.length > limit ||
        rows.some((r) => r?.companyId !== companyId)
      )
        invalid();
      return rows;
    },
    comments: async (
      session,
      companyId,
      issueId,
      { after, limit = 50 } = {},
    ) => {
      await resource(session, companyId, "issues", issueId);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100)
        reject("Paperclip 评论分页参数无效");
      const query = new URLSearchParams({ order: "asc", limit: String(limit) });
      if (after) {
        const anchor = await read(
          session,
          `/api/issues/${segment(issueId)}/comments/${segment(after)}`,
        );
        if (
          anchor?.id !== after ||
          anchor.companyId !== companyId ||
          anchor.issueId !== issueId
        )
          invalid();
        query.set("after", opaque(after));
      }
      const rows = await read(
        session,
        `/api/issues/${segment(issueId)}/comments?${query}`,
      );
      if (
        !Array.isArray(rows) ||
        rows.length > limit ||
        rows.some((r) => r?.companyId !== companyId || r.issueId !== issueId)
      )
        invalid();
      return rows;
    },
  };
}
