import path from "node:path";
import os from "node:os";
import { writeFile, mkdir, rename, lstat, unlink } from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import {
  RuntimeFileEngine,
  relativeFile,
  fileError,
} from "./runtime-file-engine.mjs";
import {
  readFileRegistry,
  rootAllows,
  runtimeRootAllows,
} from "./runtime-files.mjs";
import { localFilesMachine } from "./runtime-file-machine.mjs";
export { localFilesMachine } from "./runtime-file-machine.mjs";
const hash = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const uuid = (value) =>
  typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9-]{27}$/i.test(value);
const pair = (g, user, agent) => g.user_id === user && g.agent_id === agent;

export class FileDirectorySettings {
  constructor({
    files,
    read,
    authorizeWorkspace,
    lookup,
    json,
    localMachine = () =>
      localFilesMachine({
        configPath: path.join(
          path.dirname(files.registryPath),
          "runtime-machine.json",
        ),
      }),
    bases,
    computerRoot = "/",
  }) {
    Object.assign(this, {
      files,
      read,
      authorizeWorkspace,
      lookup,
      json,
      localMachine,
      computerRoot,
    });
    this.bases = bases || [
      { id: "home", label: "个人目录", path: os.homedir(), minDepth: 1 },
      ...(process.platform === "darwin"
        ? [{ id: "volumes", label: "外接磁盘", path: "/Volumes", minDepth: 2 }]
        : []),
    ];
    this.tickets = new Map();
    this.inflight = new Map();
    this.tail = Promise.resolve();
  }
  async context(session, workspace, agentID, owner = false) {
    const independent = typeof agentID === "object" && agentID !== null;
    if (!uuid(independent ? agentID.runtime_id : agentID))
      throw fileError(400, "请选择运行时电脑");
    await this.authorizeWorkspace(session, workspace);
    let agent;
    if (!independent) {
      agent = await this.read(
        session,
        `/api/agents/${agentID}`,
        undefined,
        workspace,
      );
      if (
        agent?.id !== agentID ||
        agent.archived_at ||
        !agent.runtime_id ||
        (agent.workspace_id && agent.workspace_id !== workspace)
      )
        throw fileError(409, "智能体未绑定可用运行时");
    }
    const rows = await this.read(
      session,
      "/api/runtimes",
      undefined,
      workspace,
    );
    if (!Array.isArray(rows)) throw fileError(502, "运行时列表响应格式异常");
    const runtime = rows.find(
      (r) =>
        r.id === (independent ? agentID.runtime_id : agent.runtime_id) &&
        r.workspace_id === workspace,
    );
    const canManage =
      (!agent || agent?.owner_id === session.user.id) &&
      runtime?.owner_id === session.user.id &&
      !!runtime.daemon_id;
    if (owner && !canManage)
      throw fileError(
        403,
        independent
          ? "只有运行时电脑的所有者可以配置文件访问"
          : "只有智能体和运行时电脑的所有者可以配置目录",
      );
    const registry = await readFileRegistry(this.files.registryPath);
    const matching = canManage
      ? registry.hosts.filter(
          (h) =>
            h.workspace_id === workspace &&
            h.daemon_id === runtime.daemon_id &&
            h.user_ids?.includes(session.user.id),
        )
      : [];
    if (matching.length > 1)
      throw fileError(409, "电脑目录配置重复，请联系电脑所有者");
    const host = matching[0];
    if (host && (!host.id || !Array.isArray(host.roots)))
      throw fileError(503, "电脑目录配置无效");
    let local = null;
    if (canManage && !host?.url && process.platform !== "win32")
      local = await this.localMachine();
    const localVerified =
      !!local &&
      local.daemon_id === runtime?.daemon_id &&
      local.workspaces?.some((w) => w.id === workspace);
    return {
      agent,
      runtime,
      registry,
      host,
      canManage,
      localVerified,
      revision: hash(registry),
      binding: hash([
        agent?.id,
        agent?.owner_id,
        runtime?.id,
        runtime?.owner_id,
        runtime?.daemon_id,
        host?.id || null,
        host?.url || null,
      ]),
    };
  }
  snapshot(ctx, session) {
    const { agent, runtime, host, canManage, localVerified, revision } = ctx;
    const eligible = (root) =>
      !root.owner_id || root.owner_id === session.user.id;
    const available = (host?.roots || []).filter(eligible);
    return {
      agent_id: agent?.id,
      runtime_id: runtime?.id,
      machine: host?.label || runtime?.custom_name || runtime?.name || "未绑定",
      can_manage: canManage,
      revision,
      computer_available:
        canManage &&
        (localVerified ||
          !!available.find((r) => r.access_scope === "computer")),
      mode: !canManage
        ? "unavailable"
        : host?.url
          ? "catalog"
          : localVerified
            ? "local"
            : "unavailable",
      message: !canManage
        ? !agent
          ? "只有运行时电脑的所有者可以配置文件访问"
          : "只有智能体和运行时电脑的所有者可以配置目录"
        : host?.url
          ? "从电脑端连接器已登记的目录中选择"
          : localVerified
            ? !agent
              ? "选择项目文件夹或整台电脑后，确认授予当前账号只读权限"
              : "选择项目文件夹或整台电脑后，确认授予当前账号和此智能体只读权限"
            : "尚未核实运行时电脑连接，请在对应电脑启动文件连接器",
      roots: available
        .filter((r) =>
          !agent
            ? runtimeRootAllows(r, session.user.id, runtime)
            : rootAllows(r, session.user.id, agent.id, {
                ...runtime,
                agent_owner_id: agent?.owner_id,
              }),
        )
        .map((r) => ({
          id: r.id,
          label: r.label || r.id,
          path: host.url ? undefined : r.path,
          access_scope: r.access_scope || "directory",
        })),
      catalog:
        canManage && host?.url
          ? available.map((r) => ({ id: r.id, label: r.label || r.id }))
          : [],
      bases:
        canManage && localVerified
          ? this.bases.map(({ id, label }) => ({ id, label }))
          : [],
    };
  }
  async directory(ctx, baseID, value, offset = 0, version) {
    if (!ctx.localVerified || ctx.host?.url)
      throw fileError(403, "只能选择已核实的运行时电脑目录");
    const base = this.bases.find((b) => b.id === baseID);
    if (!base) throw fileError(400, "目录位置无效");
    const relative = relativeFile(value || "");
    if (
      relative
        .split("/")
        .some(
          (p) =>
            p.startsWith(".") || ["Library", "AppData", "Windows"].includes(p),
        )
    )
      throw fileError(403, "该目录不适合作为项目文件授权");
    const engine = new RuntimeFileEngine([{ id: base.id, path: base.path }]);
    const result = await engine.query({
      action: "list",
      root_id: base.id,
      path: relative,
      offset,
      version,
    });
    return {
      base,
      relative,
      result,
      entry: await engine.resolve(base.id, relative),
    };
  }
  async candidate(ctx, session, workspace, data) {
    if (data.access_scope !== undefined && data.access_scope !== "computer")
      throw fileError(400, "文件访问范围无效");
    let value;
    if (ctx.host?.url) {
      let capabilities;
      try {
        capabilities = await this.files.remote(
          {
            host: ctx.host,
            agent: ctx.agent?.id,
            runtime: ctx.runtime.id,
            revision: ctx.binding,
          },
          session,
          workspace,
          { action: "capabilities" },
          AbortSignal.timeout(10000),
        );
      } catch {
        throw fileError(409, "请更新电脑端文件连接器以支持目录授权");
      }
      if (
        capabilities.protocol !== "files-v2" ||
        capabilities.machine_id !== ctx.host.id ||
        capabilities.root_identity !== true
      )
        throw fileError(409, "电脑端连接器尚不支持目录身份核对");
      if (!ctx.agent && capabilities.runtime_viewer !== true)
        throw fileError(409, "请更新电脑端连接器以支持独立文件查看");
      const root = ctx.host.roots.find(
        (r) =>
          (data.access_scope === "computer"
            ? r.access_scope === "computer"
            : r.id === data.catalog_root_id) &&
          (!r.owner_id || r.owner_id === session.user.id),
      );
      if (!root) throw fileError(403, "目录未在电脑端登记");
      if (
        root.access_scope === "computer" &&
        capabilities.computer_browsing !== true
      )
        throw fileError(409, "请更新电脑端连接器以支持整台电脑只读浏览");
      const result = await this.files.remote(
        {
          host: ctx.host,
          agent: ctx.agent?.id,
          runtime: ctx.runtime.id,
          revision: ctx.binding,
        },
        session,
        workspace,
        {
          action: "list",
          root_id: root.id,
          path: "",
          root_identity: root.identity,
          access_scope: root.access_scope,
        },
        AbortSignal.timeout(20000),
      );
      if (!result.version) throw fileError(502, "电脑未返回目录身份");
      value = {
        catalog: root.id,
        label: root.label || root.id,
        identity: result.version.split(":").slice(0, 2).join(":"),
        display: root.label || root.id,
        access_scope: root.access_scope || "directory",
      };
    } else if (data.access_scope === "computer") {
      if (!ctx.localVerified)
        throw fileError(403, "只能授权已核实的运行时电脑");
      if (data.path || data.base_id || data.catalog_root_id)
        throw fileError(400, "整台电脑访问位置由运行时确定");
      const engine = new RuntimeFileEngine([
        { id: "computer", path: this.computerRoot, access_scope: "computer" },
      ]);
      const entry = await engine.resolve("computer", "");
      value = {
        path: entry.path,
        identity: entry.rootIdentity,
        label: "整台电脑（只读）",
        display: entry.path,
        access_scope: "computer",
      };
    } else {
      const dir = await this.directory(ctx, data.base_id, data.path);
      if (dir.relative.split("/").filter(Boolean).length < dir.base.minDepth)
        throw fileError(
          403,
          "请选择具体项目文件夹，不能授权整个个人目录或磁盘",
        );
      value = {
        base_id: dir.base.id,
        relative: dir.relative,
        path: dir.entry.path,
        identity: dir.result.version.split(":").slice(0, 2).join(":"),
        label: path.basename(dir.entry.path),
        display: dir.entry.path,
        access_scope: "directory",
      };
    }
    return value;
  }
  async transaction(action) {
    const next = this.tail.then(action);
    this.tail = next.catch(() => {});
    return next;
  }
  async persist(registry, expected) {
    const file = this.files.registryPath;
    if (hash(await readFileRegistry(file)) !== expected)
      throw fileError(409, "目录授权已更新，请刷新设置后重试");
    try {
      if ((await lstat(file)).isSymbolicLink())
        throw fileError(403, "目录授权配置不能是符号链接");
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(registry), {
        mode: 0o600,
        flag: "wx",
      });
      await rename(temp, file);
    } finally {
      await unlink(temp).catch(() => {});
    }
  }
  target(data) {
    if (data.runtime_id !== undefined) {
      if (data.agent_id !== undefined)
        throw fileError(400, "文件访问范围不能混用智能体和运行时");
      return { runtime_id: data.runtime_id };
    }
    return data.agent_id;
  }
  async mutate(req, session, workspace, data, revoke) {
    if (!uuid(data.request_id) || data.confirmed !== true)
      throw fileError(400, "请明确确认本次目录授权操作");
    if (data.user_id !== undefined || data.user_ids !== undefined)
      throw fileError(400, "授权账号固定为当前登录账号");
    return this.transaction(async () => {
      let ctx = await this.context(session, workspace, this.target(data), true);
      if (this.lookup(req)?.id !== session.id)
        throw fileError(401, "登录已失效");
      const signature = hash([
        revoke ? "revoke" : "grant",
        this.target(data),
        data.root_id || null,
        data.candidate_id || null,
      ]);
      const previous = ctx.registry.directory_operations?.find(
        (o) => o.id === data.request_id && o.user === session.user.id,
      );
      if (previous) {
        if (previous.signature !== signature)
          throw fileError(409, "请求标识已用于其他目录操作");
        return this.snapshot(ctx, session);
      }
      if (data.revision !== ctx.revision)
        throw fileError(409, "目录授权已更新，请刷新设置后重试");
      let rootID, accessScope;
      const independent = !ctx.agent;
      if (revoke) {
        const root = ctx.host?.roots.find(
          (r) =>
            r.id === data.root_id &&
            (!r.owner_id || r.owner_id === session.user.id),
        );
        if (!root) throw fileError(404, "目录授权不存在");
        accessScope = root.access_scope || "directory";
        if (independent) {
          root.viewer_grants = (root.viewer_grants || []).filter(
            (g) =>
              !(
                g.user_id === session.user.id && g.runtime_id === ctx.runtime.id
              ),
          );
          root.denied_viewers = [
            ...(root.denied_viewers || []).filter(
              (g) =>
                !(
                  g.user_id === session.user.id &&
                  g.runtime_id === ctx.runtime.id
                ),
            ),
            { user_id: session.user.id, runtime_id: ctx.runtime.id },
          ];
        } else {
          root.denied_grants = [
            ...(root.denied_grants || []).filter(
              (g) => !pair(g, session.user.id, ctx.agent.id),
            ),
            { user_id: session.user.id, agent_id: ctx.agent.id },
          ];
          root.ui_grants = (root.ui_grants || []).filter(
            (g) => !pair(g, session.user.id, ctx.agent.id),
          );
        }
        if (
          root.ui_managed &&
          !root.ui_grants?.length &&
          !root.viewer_grants?.length &&
          !root.agent_ids?.length
        )
          ctx.host.roots = ctx.host.roots.filter((r) => r.id !== root.id);
        rootID = root.id;
      } else {
        const ticket = this.tickets.get(data.candidate_id);
        if (
          !ticket ||
          ticket.user !== session.user.id ||
          ticket.workspace !== workspace ||
          ticket.agent !== ctx.agent?.id ||
          ticket.runtime !== ctx.runtime.id ||
          ticket.binding !== ctx.binding ||
          ticket.expires < Date.now() ||
          ticket.revision !== ctx.revision
        )
          throw fileError(409, "目录选择已失效，请重新选择并确认");
        if (
          ticket.value.access_scope === "computer" &&
          data.computer_confirmed !== true
        )
          throw fileError(400, "请明确确认整台电脑的只读访问范围");
        const fresh = await this.candidate(
          ctx,
          session,
          workspace,
          ticket.input,
        );
        accessScope = fresh.access_scope;
        if (
          fresh.identity !== ticket.value.identity ||
          fresh.path !== ticket.value.path ||
          fresh.catalog !== ticket.value.catalog ||
          fresh.access_scope !== ticket.value.access_scope
        )
          throw fileError(409, "目录已变化，请重新选择并确认");
        const again = await this.context(
          session,
          workspace,
          this.target(data),
          true,
        );
        if (again.binding !== ctx.binding || again.revision !== ctx.revision)
          throw fileError(409, "电脑或授权已变化，请刷新设置后重试");
        if (!ctx.host) {
          ctx.host = {
            id: `local-${randomUUID()}`,
            owner_id: session.user.id,
            label: ctx.runtime.custom_name || ctx.runtime.name,
            workspace_id: workspace,
            daemon_id: ctx.runtime.daemon_id,
            user_ids: [session.user.id],
            roots: [],
          };
          ctx.registry.hosts.push(ctx.host);
        }
        let root = fresh.catalog
          ? ctx.host.roots.find((r) => r.id === fresh.catalog)
          : ctx.host.roots.find(
              (r) => r.path === fresh.path && r.owner_id === session.user.id,
            );
        if (!root) {
          if (ctx.host.roots.length >= 200)
            throw fileError(413, "目录授权数量过多，请先撤销不用的授权");
          root = {
            id: `project-${randomUUID()}`,
            owner_id: session.user.id,
            ui_managed: true,
            label: fresh.label,
            path: fresh.path,
            identity: fresh.identity,
            agent_ids: [],
            user_ids: [],
            ui_grants: [],
            access_scope: fresh.access_scope,
          };
          ctx.host.roots.push(root);
        }
        if ((root.access_scope || "directory") !== fresh.access_scope)
          throw fileError(409, "目录授权范围已变化，请重新选择");
        if (root.identity && root.identity !== fresh.identity)
          throw fileError(409, "目录已被替换，请由电脑端重新登记");
        root.identity = fresh.identity;
        if (independent) {
          if (
            (root.viewer_grants || []).filter(
              (g) =>
                !(
                  g.user_id === session.user.id &&
                  g.runtime_id === ctx.runtime.id
                ),
            ).length >= 200
          )
            throw fileError(413, "目录授权数量过多，请先撤销不用的授权");
          root.viewer_grants = [
            ...(root.viewer_grants || []).filter(
              (g) =>
                !(
                  g.user_id === session.user.id &&
                  g.runtime_id === ctx.runtime.id
                ),
            ),
            {
              user_id: session.user.id,
              runtime_id: ctx.runtime.id,
              owner_id: ctx.runtime.owner_id,
              daemon_id: ctx.runtime.daemon_id,
            },
          ];
          root.denied_viewers = (root.denied_viewers || []).filter(
            (g) =>
              !(
                g.user_id === session.user.id && g.runtime_id === ctx.runtime.id
              ),
          );
        } else {
          if (
            (root.ui_grants || []).filter(
              (g) => !pair(g, session.user.id, ctx.agent.id),
            ).length >= 200
          )
            throw fileError(413, "目录授权数量过多，请先撤销不用的授权");
          root.ui_grants = [
            ...(root.ui_grants || []).filter(
              (g) => !pair(g, session.user.id, ctx.agent.id),
            ),
            {
              user_id: session.user.id,
              agent_id: ctx.agent.id,
              owner_id: ctx.runtime.owner_id,
              runtime_id: ctx.runtime.id,
              daemon_id: ctx.runtime.daemon_id,
            },
          ];
          root.denied_grants = (root.denied_grants || []).filter(
            (g) => !pair(g, session.user.id, ctx.agent.id),
          );
        }
        rootID = root.id;
      }
      ctx.registry.directory_operations = [
        ...(ctx.registry.directory_operations || []).slice(-99),
        { id: data.request_id, user: session.user.id, signature },
      ];
      ctx.registry.directory_audit = [
        ...(ctx.registry.directory_audit || []).slice(-199),
        {
          id: data.request_id,
          actor: session.user.id,
          workspace,
          agent: ctx.agent?.id,
          runtime: ctx.runtime.id,
          daemon: ctx.runtime.daemon_id,
          root_id: rootID,
          action: revoke ? "revoke" : "grant",
          access_scope: accessScope,
          at: new Date().toISOString(),
        },
      ];
      const final = await this.context(
        session,
        workspace,
        this.target(data),
        true,
      );
      if (this.lookup(req)?.id !== session.id)
        throw fileError(401, "登录已失效");
      if (final.binding !== ctx.binding || final.revision !== ctx.revision)
        throw fileError(409, "电脑或授权已变化，请重新打开目录设置");
      await this.persist(ctx.registry, ctx.revision);
      return this.snapshot(
        await this.context(session, workspace, this.target(data), true),
        session,
      );
    });
  }
  async handle(req, res, session, url, data) {
    const workspace = req.headers["x-workspace-id"];
    const action = url.pathname.slice("/app/runtime-files/settings".length);
    const isRead = req.method === "GET" && action === "";
    if (
      !isRead &&
      (req.method !== "POST" ||
        !["/browse", "/prepare", "/grant", "/revoke"].includes(action))
    )
      throw fileError(405, "不支持的目录授权操作");
    if (!isRead && (!data || typeof data !== "object" || Array.isArray(data)))
      throw fileError(400, "目录授权请求无效");
    const count = this.inflight.get(session.user.id) || 0;
    if (count >= 2) throw fileError(429, "目录设置请求过多，请稍后重试");
    this.inflight.set(session.user.id, count + 1);
    try {
      if (isRead) {
        const ctx = await this.context(
          session,
          workspace,
          this.target(Object.fromEntries(url.searchParams)),
        );
        if (this.lookup(req)?.id !== session.id)
          throw fileError(401, "登录已失效");
        return this.json(res, 200, this.snapshot(ctx, session));
      }
      if (action === "/grant" || action === "/revoke")
        return this.json(
          res,
          200,
          await this.mutate(
            req,
            session,
            workspace,
            data,
            action === "/revoke",
          ),
        );
      const ctx = await this.context(
        session,
        workspace,
        this.target(data),
        true,
      );
      let result;
      if (action === "/browse") {
        const dir = await this.directory(
          ctx,
          data.base_id,
          data.path,
          data.offset,
          data.version,
        );
        result = {
          ...dir.result,
          entries: dir.result.entries.filter(
            (e) =>
              e.kind === "directory" &&
              !e.name.startsWith(".") &&
              !["Library", "AppData", "Windows"].includes(e.name),
          ),
        };
      } else {
        for (const [id, ticket] of this.tickets)
          if (ticket.expires < Date.now()) this.tickets.delete(id);
        if (this.tickets.size >= 500)
          throw fileError(429, "待确认目录过多，请稍后重试");
        const value = await this.candidate(ctx, session, workspace, data),
          id = randomUUID();
        this.tickets.set(id, {
          user: session.user.id,
          workspace,
          agent: ctx.agent?.id,
          runtime: ctx.runtime.id,
          binding: ctx.binding,
          revision: ctx.revision,
          input: {
            base_id: data.base_id,
            path: data.path,
            catalog_root_id: data.catalog_root_id,
            access_scope: data.access_scope,
          },
          value,
          expires: Date.now() + 5 * 60000,
        });
        result = {
          candidate_id: id,
          display_path: value.display,
          machine: ctx.runtime.custom_name || ctx.runtime.name,
          agent: ctx.agent?.name,
          account: session.user.email
            ? `${session.user.name || ""} (${session.user.email})`
            : session.user.name,
          revision: ctx.revision,
          access_scope: value.access_scope,
        };
      }
      const fresh = await this.context(
        session,
        workspace,
        this.target(data),
        true,
      );
      if (this.lookup(req)?.id !== session.id)
        throw fileError(401, "登录已失效");
      if (fresh.binding !== ctx.binding || fresh.revision !== ctx.revision)
        throw fileError(409, "电脑或授权已变化，请重新打开目录设置");
      return this.json(res, 200, result);
    } finally {
      const left = (this.inflight.get(session.user.id) || 1) - 1;
      if (left) this.inflight.set(session.user.id, left);
      else this.inflight.delete(session.user.id);
    }
  }
}
