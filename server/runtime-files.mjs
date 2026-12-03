import path from "node:path";
import { readFile } from "node:fs/promises";
import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { localFilesMachine } from "./runtime-file-machine.mjs";
import { RuntimeFileEngine, fileError } from "./runtime-file-engine.mjs";

const hash = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function rootAllows(root, user, agent, runtime) {
  if (
    root.denied_grants?.some((g) => g.user_id === user && g.agent_id === agent)
  )
    return false;
  const manual =
    root.agent_ids?.includes(agent) &&
    (!root.user_ids || root.user_ids.includes(user));
  const selected = root.ui_grants?.some(
    (g) =>
      g.user_id === user &&
      g.agent_id === agent &&
      g.runtime_id === runtime?.id &&
      g.owner_id === runtime?.owner_id &&
      g.owner_id === runtime?.agent_owner_id &&
      g.daemon_id === runtime?.daemon_id,
  );
  return !!(manual || selected);
}
export function runtimeRootAllows(root, user, runtime) {
  if (
    root.denied_viewers?.some(
      (g) => g.user_id === user && g.runtime_id === runtime.id,
    )
  )
    return false;
  return !!root.viewer_grants?.some(
    (g) =>
      g.user_id === user &&
      g.runtime_id === runtime.id &&
      g.owner_id === runtime.owner_id &&
      g.daemon_id === runtime.daemon_id,
  );
}
export async function readFileRegistry(file) {
  try {
    const value = JSON.parse(await readFile(file, "utf8"));
    if (!Array.isArray(value.hosts)) throw Error();
    return value;
  } catch (error) {
    if (error.code === "ENOENT") return { hosts: [] };
    throw fileError(503, "文件目录配置无法读取，请联系电脑所有者");
  }
}
export function signFileRequest(token, machine, subject, data) {
  const claim = {
    audience: machine,
    subject,
    request: hash(data),
    expires: Date.now() + 20000,
    nonce: randomUUID(),
  };
  return {
    ...claim,
    signature: createHmac("sha256", token)
      .update(JSON.stringify(claim))
      .digest("hex"),
  };
}
export function verifyFileRequest(token, machine, data, permit) {
  if (
    !permit ||
    permit.audience !== machine ||
    !permit.subject?.user ||
    !permit.subject?.workspace ||
    (!permit.subject?.agent && !permit.subject?.runtime) ||
    !permit.subject?.binding ||
    permit.request !== hash(data) ||
    !Number.isSafeInteger(permit.expires) ||
    permit.expires < Date.now() ||
    permit.expires > Date.now() + 21000
  )
    return false;
  const { signature, ...claim } = permit;
  const expected = createHmac("sha256", token)
    .update(JSON.stringify(claim))
    .digest("hex");
  return (
    typeof signature === "string" &&
    signature.length === expected.length &&
    timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
  );
}
export async function readFileJSON(response) {
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 16 * 1024 * 1024) throw fileError(413, "文件预览响应过大");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
export class RuntimeFiles {
  constructor({
    registryPath,
    authorize,
    authorizeWorkspace,
    lookup,
    readUpstream,
    json,
    localMachine = () =>
      localFilesMachine({
        configPath: path.join(
          path.dirname(registryPath),
          "runtime-machine.json",
        ),
      }),
    computerRoot = "/",
  }) {
    Object.assign(this, {
      registryPath,
      authorize,
      authorizeWorkspace,
      lookup,
      readUpstream,
      json,
      localMachine,
      computerRoot,
    });
    this.inflight = new Map();
  }
  async binding(session, workspace, scope) {
    if (!/^[\da-f]{8}-[\da-f-]{27}$/i.test(workspace || ""))
      throw fileError(400, "请选择工作区");
    const independent = scope.computer_id !== undefined;
    if (
      independent &&
      (!/^[\da-f]{8}-[\da-f-]{27}$/i.test(scope.computer_id || "") ||
        scope.chat_session_id !== undefined ||
        scope.group_id !== undefined ||
        scope.agent_id !== undefined)
    )
      throw fileError(400, "请选择运行时电脑，不需要智能体或会话");
    if (independent) await this.authorizeWorkspace(session, workspace);
    const binding = independent
      ? { runtime: scope.computer_id }
      : await this.authorize(
          session,
          workspace,
          scope.chat_session_id,
          undefined,
          scope.group_id !== undefined || scope.agent_id !== undefined
            ? { group_id: scope.group_id, agent_id: scope.agent_id }
            : undefined,
        );
    // v0.7 exposes a list, not GET /api/runtimes/:id. Admin list visibility
    // alone does not grant access to private runtime data.
    const runtimes = await this.readUpstream(
      session,
      "/api/runtimes",
      undefined,
      workspace,
    );
    if (!Array.isArray(runtimes))
      throw fileError(502, "运行时列表响应格式异常");
    const runtime = runtimes.find(
      (r) => r.id === binding.runtime && r.workspace_id === workspace,
    );
    if (
      !runtime ||
      !runtime.owner_id ||
      !(
        runtime.owner_id === session.user.id ||
        runtime.visibility === "public" ||
        (runtime.visibility === "private" &&
          runtime.shared_with?.includes(session.user.id))
      )
    )
      throw fileError(403, "无权读取此运行时电脑");
    if (
      !runtime.daemon_id ||
      (runtime.workspace_id && runtime.workspace_id !== workspace)
    )
      throw fileError(409, "无法核对运行时电脑身份");
    const registry = await readFileRegistry(this.registryPath);
    const matches = registry.hosts.filter(
      (h) =>
        h.daemon_id === runtime.daemon_id &&
        h.workspace_id === workspace &&
        h.user_ids?.includes(session.user.id),
    );
    if (matches.length > 1)
      throw fileError(409, "电脑目录配置重复，请联系电脑所有者");
    let host = matches[0];
    if (
      host &&
      (typeof host.id !== "string" || !host.id || !Array.isArray(host.roots))
    )
      throw fileError(503, "电脑目录配置无效");
    const ownerDirect =
      independent &&
      runtime.owner_id === session.user.id &&
      runtime.runtime_mode !== "cloud";
    let directLocal = false;
    if (ownerDirect && !host?.url && process.platform !== "win32") {
      const machine = await this.localMachine();
      if (
        machine?.daemon_id === runtime.daemon_id &&
        machine.workspaces?.some((w) => w.id === workspace)
      ) {
        const root = {
          id: "computer",
          label: "整台电脑（只读）",
          path: this.computerRoot,
          access_scope: "computer",
        };
        const entry = await new RuntimeFileEngine([root]).resolve(root.id, "");
        root.path = entry.path;
        root.identity = entry.rootIdentity;
        host = {
          id: `local-${runtime.daemon_id}`,
          daemon_id: runtime.daemon_id,
          workspace_id: workspace,
          label: runtime.custom_name || runtime.name,
          user_ids: [session.user.id],
          roots: [root],
        };
        directLocal = true;
      }
    }
    const roots = (host?.roots || []).filter(
      (r) =>
        /^[a-zA-Z0-9_-]{1,80}$/.test(r.id) &&
        (directLocal ||
          (ownerDirect && !!host?.url) ||
          (independent
            ? runtimeRootAllows(r, session.user.id, runtime)
            : rootAllows(r, session.user.id, binding.agent, {
                ...runtime,
                agent_owner_id: binding.agent_owner,
              }))) &&
        (host.url || path.isAbsolute(r.path || "")),
    );
    return {
      ...binding,
      host,
      roots,
      direct_browsing: directLocal || (ownerDirect && !!host?.url),
      machine: host?.label || runtime.custom_name || runtime.name,
      revision: hash([
        binding.agent,
        binding.runtime,
        runtime.daemon_id,
        runtime.owner_id,
        runtime.visibility,
        runtime.shared_with,
        session.user.id,
        host || null,
      ]),
    };
  }
  async remote(context, session, workspace, data, signal) {
    const host = context.host;
    let endpoint;
    try {
      endpoint = new URL(host.url);
      if (
        endpoint.username ||
        endpoint.password ||
        endpoint.search ||
        endpoint.hash ||
        (endpoint.protocol !== "https:" &&
          !(
            endpoint.protocol === "http:" &&
            ["127.0.0.1", "[::1]", "localhost"].includes(endpoint.hostname)
          )) ||
        typeof host.token !== "string" ||
        host.token.length < 32
      )
        throw Error();
    } catch {
      throw fileError(503, "电脑连接需配置 HTTPS 和独立凭据");
    }
    let response;
    try {
      response = await fetch(new URL("/query", endpoint), {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          Authorization: `Bearer ${host.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...data,
          permit: signFileRequest(
            host.token,
            host.id,
            {
              user: session.user.id,
              workspace,
              ...(context.agent
                ? { agent: context.agent }
                : { runtime: context.runtime }),
              binding: context.revision,
            },
            data,
          ),
        }),
      });
      const result = await readFileJSON(response);
      if (!response.ok)
        throw fileError(
          [400, 403, 404, 409, 413, 415, 422, 429].includes(response.status)
            ? response.status
            : 503,
          result.error || "电脑文件读取失败",
        );
      if (
        data.root_identity &&
        response.headers.get("X-Files-Root-Identity") !== data.root_identity
      )
        throw fileError(409, "电脑端连接器尚不支持目录身份核对");
      if (
        data.access_scope === "computer" &&
        response.headers.get("X-Files-Computer-Read-Policy") !== "v1"
      )
        throw fileError(409, "请更新电脑端连接器以支持整台电脑只读浏览");
      if (
        !context.agent &&
        response.headers.get("X-Files-Viewer-Scope") !== "runtime-v1"
      )
        throw fileError(409, "请更新电脑端连接器以支持独立文件查看");
      return result;
    } catch (error) {
      if (error.status) throw error;
      throw fileError(503, "电脑离线或文件读取超时，请稍后重试");
    }
  }
  async handle(req, res, session, data) {
    if (req.method !== "POST") throw fileError(405, "不支持的文件操作");
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw fileError(400, "文件请求无效");
    if (!["roots", "list", "preview"].includes(data.action))
      throw fileError(400, "不支持的文件操作");
    const workspace = req.headers["x-workspace-id"];
    const scope = Object.fromEntries(
      ["computer_id", "chat_session_id", "group_id", "agent_id"]
        .filter((k) => data[k] !== undefined)
        .map((k) => [k, data[k]]),
    );
    const initial = await this.binding(session, workspace, scope);
    const reauthorize = async () => {
      if (this.lookup(req)?.id !== session.id)
        throw fileError(401, "登录已失效");
      const fresh = await this.binding(session, workspace, scope);
      if (fresh.revision !== initial.revision)
        throw fileError(409, "电脑或目录授权已变化，请刷新文件面板");
    };
    if (data.action === "roots") {
      await reauthorize();
      return this.json(res, 200, {
        configured: !!initial.host,
        direct_browsing: initial.direct_browsing,
        machine: initial.machine,
        machine_id: initial.host?.id,
        runtime_id: initial.runtime,
        binding_version: initial.revision,
        roots: initial.roots.map((r) => ({
          id: r.id,
          label: r.label || r.id,
          access_scope: r.access_scope || "directory",
        })),
      });
    }
    if (!initial.host || !initial.roots.some((r) => r.id === data.root_id))
      throw fileError(403, "此项目目录尚未授权");
    if (
      data.runtime_id !== initial.runtime ||
      data.binding_version !== initial.revision
    )
      throw fileError(409, "电脑或目录绑定已变化，请刷新文件面板");
    const count = this.inflight.get(session.user.id) || 0;
    if (count >= 4) throw fileError(429, "文件读取请求过多，请稍后重试");
    this.inflight.set(session.user.id, count + 1);
    const controller = new AbortController();
    const close = () => controller.abort();
    res.once("close", close);
    try {
      const clean = {
        action: data.action,
        root_id: data.root_id,
        path: data.path || "",
        offset: data.offset,
        version: data.version,
        root_identity: initial.roots.find((r) => r.id === data.root_id)
          ?.identity,
        access_scope: initial.roots.find((r) => r.id === data.root_id)
          ?.access_scope,
      };
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(20000),
      ]);
      const result = initial.host.url
        ? await this.remote(initial, session, workspace, clean, signal)
        : await new RuntimeFileEngine(initial.roots).query(clean, signal);
      await reauthorize();
      if (!controller.signal.aborted) this.json(res, 200, result);
    } finally {
      res.removeListener("close", close);
      const n = (this.inflight.get(session.user.id) || 1) - 1;
      if (n) this.inflight.set(session.user.id, n);
      else this.inflight.delete(session.user.id);
    }
  }
}
