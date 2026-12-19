import { ResultMonitor, ResultReaders } from "./result-monitor.mjs";
import { ResultFeed } from "./result-feed.mjs";
import { orcaEvents } from "./providers/orca/events.mjs";
import { OrcaError } from "./providers/orca/transport.mjs";
import { ChatAutocomplete, completionInput } from "./chat-autocomplete.mjs";
import { AuthSessions } from "./auth-sessions.mjs";
import { paperclipTransport } from "./providers/paperclip/transport.mjs";
import { PaperclipManagement } from "./providers/paperclip/management.mjs";
import { createMulticaCompatibility } from "./providers/multica/http-compatibility.mjs";
import {
  isGroupExecutionSession,
  multicaGroupPort,
} from "./providers/multica/group-port.mjs";
import { MulticaUIExtension } from "./providers/multica/ui-extension.mjs";
import { latestContextUsage } from "./context-usage.mjs";
import { createServer } from "node:http";
import { randomBytes, createHash } from "node:crypto";
import { multicaTransport } from "./providers/multica/transport.mjs";
import { MulticaManagement } from "./providers/multica/management.mjs";
import { ManagementService } from "./management-service/index.mjs";
import { AttachmentThumbnails } from "./attachment-thumbnails.mjs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { GroupStore } from "./groups.mjs";
import { OrcaGroupBridge } from "./providers/orca/group-bridge.mjs";
import { sendBuffer } from "./http-response.mjs";
import { AutopilotAccount } from "./autopilot-account.mjs";
import { chatOverview } from "./chat-overview.mjs";
import { GROUP_SYNC_LOGIN_REQUIRED, IssueGroups } from "./issue-groups.mjs";
import { QuotaService } from "./quota.mjs";
import { GenerationMetrics } from "./generation-metrics.mjs";
import { metricsEvents } from "./metrics-events.mjs";
import { VncProxy } from "./vnc.mjs";
import { RuntimeFiles } from "./runtime-files.mjs";
import { FileDirectorySettings } from "./file-directory-settings.mjs";

const COOKIE = "agent_chat_session";
const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
const SESSION_MS = 12 * 60 * 60 * 1000;
export function json(res, status, data) {
  const content = Buffer.from(JSON.stringify(data));
  if (res.req?.appReadStarted !== undefined)
    res.setHeader(
      "Server-Timing",
      `gateway;dur=${(performance.now() - res.req.appReadStarted).toFixed(1)}`,
    );
  return sendBuffer(
    res.req || { headers: {}, method: "GET" },
    res,
    status,
    {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
    content,
  );
}
async function body(req, limit = 65536) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit)
      throw Object.assign(new Error("请求内容过大"), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function createGateway({
  upstream = "http://localhost:8080",
  distDir = path.resolve("dist"),
  storePath = path.resolve(".local/app/groups.json"),
  secureCookies = false,
  httpsOrigin,
  expectedVersion = "v0.4.29",
  compatibleVersions = [],
  devMiddleware,
  conversationPath = ":memory:",
  quotaService = new QuotaService(),
  chatAutocomplete = new ChatAutocomplete(),
  generationMetrics = new GenerationMetrics(),
  runtimeFileRegistry,
  orcaChat,
  groupOrcaBots = process.env.AGENT_CHAT_GROUP_ORCA_BOTS === "1",
  groupOrcaAllowlist = process.env.AGENT_CHAT_GROUP_ORCA_ALLOWLIST || "",
  fileDirectorySettingsOptions,
  managementProvider, // Trusted composition/test seam; never selected by an HTTP request.
  connectionId,
  sessionStorePath,
  onSessionEvent = () => {},
  onVersionNotice = () => {},
  backend = "multica", // Trusted process configuration; never accepted from a request.
} = {}) {
  if (!["multica", "paperclip"].includes(backend))
    throw Error("Unsupported management backend");
  let httpsEntry;
  if (httpsOrigin) {
    const parsed = new URL(httpsOrigin);
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    )
      throw Error(
        "APP_HTTPS_ORIGIN must be an HTTPS origin without credentials or a path",
      );
    httpsEntry = parsed;
  }
  const target = new URL(upstream);
  if (
    !["http:", "https:"].includes(target.protocol) ||
    target.username ||
    target.password ||
    target.search ||
    target.hash
  )
    throw new Error("Invalid upstream URL");
  const activeConnectionId =
    connectionId ||
    `${backend}-${createHash("sha256").update(target.href).digest("hex").slice(0, 24)}`;
  const sessions = new AuthSessions({
    file: sessionStorePath,
    binding: JSON.stringify([backend, activeConnectionId, target.href]),
  });
  const thumbnails = new AttachmentThumbnails();
  const groupEvents = new Map();
  const scopeKey = (user, workspace) =>
    JSON.stringify([activeConnectionId, user, workspace]);
  const emitGroupEvent = (user, workspace, type, payload) => {
    const frame = `data: ${JSON.stringify({ type, payload })}\n\n`;
    for (const send of groupEvents.get(scopeKey(user, workspace)) || [])
      send(frame);
  };
  const notifyGroups = (user, workspace, group) =>
    emitGroupEvent(user, workspace, "chat:group_updated", { group_id: group });
  const orcaGroups =
    backend === "multica"
      ? new OrcaGroupBridge(orcaChat, {
          enabled: groupOrcaBots,
          allowlist: groupOrcaAllowlist,
        })
      : undefined;
  const groups = new GroupStore(storePath, {
    connectionId: activeConnectionId,
    orcaGroups,
  });
  const conversations = new IssueGroups({
    file: backend === "multica" ? conversationPath : ":memory:",
    connectionId: activeConnectionId,
    orcaGroups,
    getGroup: async (user, workspace, id) =>
      (
        await groups.handle({
          endpoint: `/app/groups/${id}`,
          method: "GET",
          data: {},
          user,
          workspace,
        })
      ).data,
    bindIssue: (user, workspace, id, issue) =>
      groups.bindIssue(user, workspace, id, issue),
    onChange: notifyGroups,
    onTurnStream: (user, workspace, payload) =>
      emitGroupEvent(user, workspace, "chat:group_turn_stream", payload),
  });
  const results = new ResultFeed(conversations.db);
  const autopilotAccount = new AutopilotAccount(conversations.db, {
    connectionId: activeConnectionId,
  });
  const cookie = (id, age = SESSION_MS / 1000) =>
    `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secureCookies ? "; Secure" : ""}`;
  const event = (type, id) =>
    onSessionEvent({
      type,
      session: createHash("sha256").update(id).digest("hex").slice(0, 12),
      at: new Date().toISOString(),
    });
  const destroy = (id, reason = "invalidated") => {
    const s = sessions.get(id);
    sessions.delete(id);
    transport.forgetSession(id);
    if (s) {
      for (const close of s.connections) close();
      event(reason, id);
    }
  };
  const lookup = (req) => {
    const id = req.headers.cookie
      ?.split(";")
      .map((p) => p.trim())
      .find((p) => p.startsWith(COOKIE + "="))
      ?.slice(COOKIE.length + 1);
    const session = sessions.get(id);
    if (!session || session.expires <= Date.now()) {
      if (id) destroy(id, "local_expired");
      return null;
    }
    return { ...session, id };
  };
  const transport = multicaTransport({
    target,
    expectedVersion,
    compatibleVersions,
    onVersionNotice,
    resolveSession: (input) => {
      if (!input.id) return input;
      const current = sessions.get(input.id);
      if (
        !current ||
        current.generation !== input.generation ||
        current.expires <= Date.now()
      )
        throw Object.assign(Error("会话已过期，请重新登录"), { status: 401 });
      return current;
    },
    commitRenewal: (input, previous, token) => {
      const current = sessions.get(input.id);
      if (
        !current ||
        current.generation !== input.generation ||
        current.token !== previous ||
        current.expires <= Date.now()
      )
        return false;
      sessions.set(input.id, { ...current, token });
      event("credential_renewed", input.id);
      return true;
    },
  });
  const {
    fetchNative: upstreamFetch,
    verifyVersion,
    read: readUpstream,
  } = transport;
  const authentication =
    backend === "paperclip" ? paperclipTransport({ upstream }) : transport;
  const loginOptions =
    backend === "paperclip"
      ? {
          title: "连接 Paperclip",
          tokenLabel: "Board API key",
          tokenPlaceholder: "使用你自己的 Paperclip Board API key",
          tokenHelp: "身份与公司访问权限由上游核对。",
          emailCode: false,
        }
      : {
          title: "连接你的 Multica",
          tokenLabel: "Personal Access Token",
          tokenPlaceholder: "在 Multica 个人设置中创建",
          tokenHelp: "使用你自己的普通用户令牌。登录后可直接刷新页面继续。",
          emailCode: true,
        };
  const management = new ManagementService({
    provider:
      managementProvider ||
      (backend === "paperclip"
        ? new PaperclipManagement(authentication)
        : new MulticaManagement(transport)),
    connectionId: activeConnectionId,
  });
  const multicaUI = new MulticaUIExtension(management.provider);
  const authorizeWorkspace = async (session, workspace) => {
    if (!UUID.test(workspace || ""))
      throw Object.assign(new Error("请选择工作区"), { status: 400 });
    const workspaces = await transport.scopes(session);
    const found = workspaces.find((w) => w.id === workspace);
    if (!found)
      throw Object.assign(new Error("无权访问此工作区"), { status: 403 });
    return found;
  };

  const authChecks = new Map();
  const authenticationFailure = async (session, original) => {
    if (original.status !== 401) return original;
    const current = session && sessions.get(session.id);
    if (!current || current.expires <= Date.now())
      return Object.assign(Error("会话已过期，请重新登录"), { status: 401 });
    const checkedToken = current.token;
    let check = authChecks.get(current.id);
    if (!check) {
      check = authentication
        .currentUser(current)
        .then((user) => ({ user }))
        .catch((error) => ({ error }))
        .finally(() => {
          if (authChecks.get(current.id) === check)
            authChecks.delete(current.id);
        });
      authChecks.set(current.id, check);
    }
    const result = await check;
    const latest = sessions.get(current.id);
    if (!latest)
      return Object.assign(Error("会话已过期，请重新登录"), { status: 401 });
    if (
      result.error?.status === 401 ||
      (result.user && result.user.id !== current.user.id)
    ) {
      if (latest.token !== checkedToken)
        return Object.assign(Error("登录凭据正在更新，请稍后重试。"), {
          status: 503,
        });
      try {
        destroy(current.id, "upstream_expired");
      } catch {
        return Object.assign(Error("登录状态暂时无法更新，请稍后重试。"), {
          status: 503,
        });
      }
      return Object.assign(Error("登录已失效，请重新登录。"), { status: 401 });
    }
    if (result.error || latest.token !== session.token)
      return Object.assign(Error("登录状态暂时无法核对，请稍后重试。"), {
        status: 503,
      });
    event("resource_denied_session_preserved", current.id);
    return Object.assign(Error("无权访问此资源，请刷新权限后重试。"), {
      status: 403,
    });
  };
  const readers =
    backend === "multica"
      ? new ResultReaders(sessionStorePath, activeConnectionId, target)
      : null;
  const monitor =
    readers &&
    new ResultMonitor(
      results,
      activeConnectionId,
      async (scope) => {
        const [, user, workspace] = JSON.parse(scope);
        let auth = await readers.open(scope);
        if (!auth) {
          for (const candidate of [...sessions.values()].reverse()) {
            const valid = () =>
              sessions.get(candidate.id)?.generation === candidate.generation &&
              candidate.expires > Date.now();
            if (
              candidate.user.id !== user ||
              candidate.connectionId !== activeConnectionId ||
              !valid()
            )
              continue;
            try {
              await authorizeWorkspace(candidate, workspace);
              auth = {
                user,
                workspace,
                valid,
                read: (p) => readUpstream(candidate, p, undefined, workspace),
              };
              break;
            } catch {
              /* Other signed-in devices may have a current session. */
            }
          }
        }
        if (!auth) return;
        const check = () => {
          if (!auth.valid()) throw Error("后台授权失效");
        };
        const orca = (room, suffix = "") => {
          check();
          const grant = orcaChat?.access(user, workspace);
          if (!grant) throw Error("无权访问此 Orca 资源");
          return orcaChat.handle(
            grant,
            room.slice(4) + suffix,
            "GET",
            {},
            null,
            check,
          );
        };
        return { ...auth, orca, goal: (room) => orca(room, "/goal") };
      },
      { hidden: () => conversations.hiddenSessions() },
    );
  const nativePort = (session, workspace, options) =>
    multicaGroupPort((path, init) =>
      readUpstream(session, path, { ...options, ...init }, workspace),
    );
  const multicaHTTP = createMulticaCompatibility({
    transport,
    authorizeWorkspace,
    authenticationFailure,
    generationMetrics,
    hiddenSessions: () => conversations.hiddenSessions(),
    onChatSent:(user,workspace,id,task)=>monitor?.track(scopeKey(user,workspace),"direct/"+id,task),
    body,
    json,
    sendBuffer,
  });

  const vnc = new VncProxy({
    lookup,
    authorize: async (
      session,
      workspace,
      chat,
      signal = AbortSignal.timeout(8000),
      groupScope,
    ) => {
      management.require("extensions.multica");
      if (
        groupScope
          ? chat !== undefined ||
            !UUID.test(groupScope.group_id || "") ||
            !UUID.test(groupScope.agent_id || "")
          : !UUID.test(chat || "")
      )
        throw Object.assign(Error("请选择智能体私聊"), { status: 400 });
      const options = { signal };
      const workspaces = await transport.scopes(session, options);
      if (!workspaces.some((w) => w.id === workspace))
        throw Object.assign(Error("无权访问此工作区"), { status: 403 });
      let agentID;
      if (groupScope) {
        const group = (
          await groups.handle({
            endpoint: `/app/groups/${groupScope.group_id}`,
            method: "GET",
            data: {},
            user: session.user.id,
            workspace,
          })
        ).data;
        if (
          group.status === "archived" ||
          !group.agent_ids.includes(groupScope.agent_id)
        )
          throw Object.assign(Error("请选择当前群内可访问的智能体"), {
            status: 403,
          });
        agentID = groupScope.agent_id;
      } else {
        const record = await nativePort(session, workspace, options).session(
          chat,
        );
        if (
          record.workspace_id !== workspace ||
          record.creator_id !== session.user.id ||
          !UUID.test(record.agent_id || "")
        )
          throw Object.assign(Error("无权访问此私聊"), { status: 403 });
        agentID = record.agent_id;
      }
      const agent = await nativePort(session, workspace, options).agent(
        agentID,
      );
      if (agent.id !== agentID || agent.archived_at || !agent.runtime_id)
        throw Object.assign(Error("智能体未绑定可用运行时"), { status: 409 });
      return {
        chat,
        agent: agent.id,
        runtime: agent.runtime_id,
        agent_owner: agent.owner_id,
      };
    },
  });

  const runtimeFiles = new RuntimeFiles({
    registryPath:
      runtimeFileRegistry ||
      path.join(path.dirname(storePath), "runtime-files.json"),
    authorize: (...args) => vnc.authorize(...args),
    authorizeWorkspace,
    lookup,
    readUpstream,
    json,
    localMachine:
      fileDirectorySettingsOptions?.directLocalMachine ||
      fileDirectorySettingsOptions?.localMachine,
    computerRoot: fileDirectorySettingsOptions?.computerRoot,
  });
  const fileDirectorySettings = new FileDirectorySettings({
    files: runtimeFiles,
    read: readUpstream,
    authorizeWorkspace,
    lookup,
    json,
    ...fileDirectorySettingsOptions,
  });
  const handler = async (req, res) => {
    req.appReadStarted = performance.now();
    const url = new URL(req.url, "http://gateway.local");
    const endpoint = url.pathname;
    const media = endpoint.match(
      /^\/app\/attachments\/([\da-f-]{36})\/media$/i,
    );
    const local = endpoint.startsWith("/app/");
    const api = endpoint.startsWith("/api/");
    let session;
    const method = req.method || "GET";
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    try {
      if (endpoint === "/healthz" || endpoint === "/readyz") {
        if (!["GET", "HEAD"].includes(method))
          return json(res, 405, { status: "method_not_allowed" });
        if (endpoint === "/readyz" && !devMiddleware) {
          const index = await stat(path.join(distDir, "index.html")).catch(
            () => null,
          );
          if (!index?.isFile())
            return json(res, 503, { status: "build_missing" });
        }
        return json(res, 200, { status: "ok" });
      }
      if ((local || api) && !["GET", "HEAD"].includes(method)) {
        const origin = req.headers.origin;
        const expectedHost = req.headers.host;
        if (
          req.headers["x-agent-chat"] !== "1" ||
          (origin && new URL(origin).host !== expectedHost) ||
          req.headers["sec-fetch-site"] === "cross-site"
        )
          return json(res, 403, { error: "请从当前应用重新操作" });
      }
      if (endpoint === "/app/config" && method === "GET")
        return json(res, 200, {
          server: target.origin,
          login: loginOptions,
          sessionHours: SESSION_MS / 3600000,
          ...(backend === "multica"
            ? { backendCompatibility: transport.verifyVersion() }
            : {}),
          ...(httpsEntry ? { httpsOrigin: httpsEntry.origin } : {}),
        });
      session = lookup(req);
      if (endpoint === "/app/session" && method === "GET") {
        if (!session) return json(res, 401, { error: "请先登录" });
        const user = await authentication.currentUser(session);
        if (user.id !== session.user.id)
          throw Object.assign(Error("登录身份已变化"), { status: 401 });
        return json(res, 200, {
          user,
          identity: management.identity(session),
          expires_at: new Date(session.expires).toISOString(),
        });
      }
      if (endpoint === "/app/session" && method === "DELETE") {
        if (session) destroy(session.id, "signed_out");
        res.setHeader("Set-Cookie", cookie("", 0));
        return json(res, 200, { signed_out: true });
      }
      if (endpoint === "/app/login/send-code" && method === "POST") {
        const data = JSON.parse((await body(req)).toString());
        if (!loginOptions.emailCode)
          return json(res, 422, {
            error: "当前连接不提供验证码登录",
            outcome: "not_submitted",
          });
        const result = await authentication.sendCode(data.email);
        return json(res, result.status, result.data);
      }
      if (
        ["/app/login/pat", "/app/login/verify-code"].includes(endpoint) &&
        method === "POST"
      ) {
        const data = JSON.parse((await body(req)).toString());
        const { token, user, authKind } = await authentication.authenticate(
          data,
          endpoint.endsWith("/verify-code") ? "verify-code" : "pat",
        );
        const previous = session;
        const id = randomBytes(32).toString("hex");
        sessions.rotate(previous?.id, id, {
          id,
          token,
          authKind,
          connectionId: activeConnectionId,
          generation: randomBytes(16).toString("hex"),
          user,
          expires: Date.now() + SESSION_MS,
          connections: new Set(),
          overviews: new Map(),
        });
        if (previous) {
          for (const close of previous.connections) close();
          transport.forgetSession(previous.id);
        }
        event("signed_in", id);
        res.setHeader("Set-Cookie", cookie(id));
        return json(res, 200, {
          user,
          identity: management.identity(sessions.get(id)),
        }); // No upstream token.
      }
      if (!local && !api) {
        if (devMiddleware)
          return devMiddleware(req, res, () =>
            json(res, 404, { error: "Not found" }),
          );
        if (!["GET", "HEAD"].includes(method))
          return json(res, 405, { error: "Method not allowed" });
        const relative = decodeURIComponent(endpoint);
        const candidate = path.resolve(distDir, "." + relative);
        if (
          !candidate.startsWith(path.resolve(distDir) + path.sep) &&
          candidate !== path.resolve(distDir)
        )
          return json(res, 404, { error: "Not found" });
        let file = candidate;
        try {
          if ((await stat(file)).isDirectory())
            file = path.join(file, "index.html");
        } catch {
          if (path.extname(relative))
            return json(res, 404, { error: "Not found" });
          file = path.join(distDir, "index.html");
        }
        const content = await readFile(file);
        const mime =
          {
            ".html": "text/html",
            ".js": "text/javascript",
            ".css": "text/css",
            ".png": "image/png",
            ".svg": "image/svg+xml",
            ".json": "application/json",
          }[path.extname(file)] || "application/octet-stream";
        if (
          mime === "text/html" &&
          httpsEntry &&
          req.headers.host !== httpsEntry.host
        ) {
          // Fragment routes are inherited by browsers across this redirect.
          // Do not use a caller-controlled Host to construct the destination.
          const destination = new URL(httpsEntry);
          destination.pathname = url.pathname;
          destination.search = url.search;
          res.writeHead(302, {
            Location: destination.href,
            "Cache-Control": "no-store",
          });
          return res.end();
        }
        return sendBuffer(
          req,
          res,
          200,
          {
            "Content-Type": mime,
            "Cache-Control":
              mime === "text/html"
                ? "no-cache"
                : relative.startsWith("/assets/")
                  ? "public, max-age=31536000, immutable"
                  : "public, max-age=3600",
          },
          content,
        );
      }
      if (endpoint.startsWith("/app/management/")) {
        // Do not clear cookies on a late 401: an old request may belong to a
        // session superseded by a login in another tab or while it was queued.
        res.setHeader(
          "X-Management-Session",
          session?.generation || req.headers["x-management-session"] || "",
        );
        if (!session)
          return json(res, 401, {
            error: "会话已过期，请重新登录",
            code: "UNAUTHENTICATED",
            outcome: "not_submitted",
          });
        if (endpoint === "/app/management/events" && method === "GET") {
          management.require("resources.events");
          const ctx = await management.context(
            session,
            url.searchParams.get("workspace_id"),
            url.searchParams.get("generation"),
            () =>
              sessions.get(session.id)?.generation === session.generation &&
              session.expires > Date.now(),
          );
          let closed = false,
            ready = false,
            unsubscribe,
            ping,
            checkWorkspace;
          const queued = [];
          const close = () => {
            if (closed) return;
            closed = true;
            clearInterval(ping);
            clearInterval(checkWorkspace);
            unsubscribe?.();
            session.connections.delete(close);
            listeners?.delete(sendGroup);
            if (listeners && !listeners.size) groupEvents.delete(scope);
            res.end();
          };
          const send = (frame) => {
            if (!closed && ctx.isCurrent()) {
              const data = `data: ${JSON.stringify(frame)}\n\n`;
              if (ready) res.write(data);
              else queued.push(data);
            }
          };
          const scope = scopeKey(session.user.id, ctx.scopeId);
          const listeners = management.provider.capabilities[
            "extensions.multica"
          ]?.available
            ? groupEvents.get(scope) || new Set()
            : null;
          const publicContext = {
            connectionId: ctx.connectionId,
            principalId: ctx.principalId,
            generation: ctx.generation,
            scopeId: ctx.scopeId,
          };
          const sendGroup = (frame) => {
            try {
              send({
                type: "extension.event",
                context: publicContext,
                extension: "multica",
                event: JSON.parse(frame.slice(6).trim()),
              });
            } catch {}
          };
          unsubscribe = await management.provider.subscribe(ctx, send, close);
          if (closed || !ctx.isCurrent()) {
            unsubscribe();
            return close();
          }
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-store",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
          });
          res.write(": connected\n\n");
          ready = true;
          for (const frame of queued) res.write(frame);
          if (listeners) {
            groupEvents.set(scope, listeners);
            listeners.add(sendGroup);
            if (orcaChat)
              checkWorkspace = setInterval(() => {
                void authorizeWorkspace(session, ctx.scopeId).catch(close);
              }, 20000);
          }
          ping = setInterval(() => {
            if (!closed) res.write(": heartbeat\n\n");
          }, 15000);
          session.connections.add(close);
          req.on("close", close);
          return;
        }
        try {
          const data = ["GET", "HEAD"].includes(method)
            ? undefined
            : JSON.parse((await body(req, 256000)).toString());
          const result = await management.handle({
            session,
            scopeId: req.headers["x-workspace-id"],
            generation: req.headers["x-management-session"],
            isCurrent: () =>
              sessions.get(session.id)?.generation === session.generation &&
              session.expires > Date.now(),
            path: endpoint.slice("/app/management".length),
            method,
            query: url.searchParams,
            data,
          });
          if (
            ["/app/management/session", "/app/management/bootstrap"].includes(
              endpoint,
            )
          ) {
            const metadata = management.provider.capabilities[
              "extensions.multica"
            ]?.available
              ? await groups.read()
              : {};
            result.legacyStorageConnectionId =
              metadata.legacyConnectionId === activeConnectionId
                ? activeConnectionId
                : null;
          }
          return json(res, 200, result);
        } catch (error) {
          error = await authenticationFailure(session, error);
          const status =
            error.status || (error instanceof SyntaxError ? 400 : 502);
          return json(res, status, {
            error:
              status === 502 && !error.code
                ? "管理后端暂不可用，请稍后刷新。"
                : error.message,
            code:
              error.code ||
              (status === 401 ? "UNAUTHENTICATED" : "REQUEST_FAILED"),
            outcome: error.outcome || "not_submitted",
          });
        }
      }
      if (!session) return json(res, 401, { error: "会话已过期，请重新登录" });
      management.require("extensions.multica");
      if (
        url.searchParams.has("generation") &&
        url.searchParams.get("generation") !== session.generation
      )
        return json(res, 409, { error: "会话已切换，请重新连接" });
      if (
        req.headers["x-app-session"] &&
        req.headers["x-app-session"] !== session.generation
      )
        return json(res, 409, { error: "会话已切换，请重新打开页面。" });
      if (
        endpoint === "/app/results/monitor" &&
        readers &&
        ["POST", "DELETE"].includes(method)
      ) {
        const workspace = req.headers["x-workspace-id"];
        await authorizeWorkspace(session, workspace);
        const scope = scopeKey(session.user.id, workspace);
        if (method === "DELETE") readers.revoke(scope);
        else {
          const data = JSON.parse((await body(req, 4096)).toString());
          if (
            !session.user.email ||
            !data.code ||
            typeof data.code !== "string"
          )
            return json(res, 400, { error: "请验证本人的邮箱" });
          await readers.authorize(scope, session.user.email, data.code);
          void monitor.run(scope).catch(() => {});
        }
        return json(res, 200, { continuous: readers.has(scope) });
      }
      if (endpoint.startsWith("/app/orca/")) {
        const stream = endpoint.match(
          /^\/app\/orca\/(direct|bot|group)\/([a-f0-9]{32})\/events$/,
        );
        const unreadStream = endpoint === "/app/orca/unread/events";
        const workspace = stream || unreadStream
          ? url.searchParams.get("workspace_id")
          : req.headers["x-workspace-id"];
        const grant = orcaChat?.access(session.user.id, workspace);
        if (endpoint === "/app/orca/access" && method === "GET" && !grant)
          return json(res, 200, { available: false });
        if (!grant) return json(res, 403, { error: "无权访问此 Orca 资源。" });
        await authorizeWorkspace(session, workspace);
        const assertCurrent = () => {
          if (
            session.expires <= Date.now() ||
            sessions.get(session.id)?.generation !== session.generation
          )
            throw new OrcaError(
              "会话已切换，请重新打开页面。",
              409,
              "orca_session_changed",
            );
        };
        assertCurrent();
        if (endpoint === "/app/orca/access" && method === "GET")
          return json(res, 200, {
            available: true,
            nativeStreaming: !!orcaChat.paired,
          });
        const data =
          method === "POST"
            ? JSON.parse(
                (
                  await body(
                    req,
                    endpoint.endsWith("/bot-picture")
                      ? 2800000
                      : endpoint.endsWith("/attach-append") ? 550000 : undefined,
                  )
                ).toString(),
              )
            : {};
        if (!data || typeof data !== "object" || Array.isArray(data))
          return json(res, 400, { error: "请检查 Orca 操作的输入。" });
        try {
          if ((stream || unreadStream) && method === "GET") {
            if (url.searchParams.get("generation") !== session.generation)
              return json(res, 409, { error: "会话已切换，请重新连接。" });
            return await orcaEvents(res, {
              chat: orcaChat,
              delta: !unreadStream && url.searchParams.get("delta") === "1",
              unread: unreadStream,
              grant,
              kind: stream?.[1],
              id: stream?.[2],
              session,
              assertCurrent,
              recheck: () => authorizeWorkspace(session, workspace),
            });
          }
          const result = await orcaChat.handle(
            grant,
            endpoint.slice("/app/orca".length),
            method,
            data,
            url.searchParams.get("before"),
            assertCurrent,
            (id, bot) => conversations.orcaModelSession(grant, id, bot),
          );
          assertCurrent();
          const sent = endpoint.match(
            /^\/app\/(orca\/(?:direct|bot)\/[a-f0-9]{32})\/(send|goal)$/,
          );
          if (method === "POST" && sent) {
            const scope = scopeKey(session.user.id, workspace);
            try {
              if (sent[2] === "send") monitor?.track(scope, sent[1], "orca");
              else {
                await results.update(scope, null, {
                  action: "goal",
                  room: sent[1],
                });
              }
            } catch {
              console.warn("Orca result tracking unavailable");
            }
          }
          if (
            endpoint === "/app/orca/catalog" &&
            orcaGroups?.enabled(undefined) &&
            orcaChat.paired
          )
            result.groupCreation = true;
          return json(res, 200, result);
        } catch (error) {
          if (error instanceof OrcaError)
            return json(res, error.status, {
              error: error.message,
              code: error.code,
              outcome: error.outcome,
            });
          return json(res, 503, {
            error: "Orca 操作暂时不可用，请刷新记录核对。",
            outcome: method === "POST" ? "uncertain" : "not_submitted",
          });
        }
      }
      if (endpoint.startsWith("/app/extensions/multica/")) {
        const ctx = await management.context(
          session,
          req.headers["x-workspace-id"],
          req.headers["x-management-session"],
          () =>
            sessions.get(session.id)?.generation === session.generation &&
            session.expires > Date.now(),
        );
        const data =
          method === "GET"
            ? undefined
            : JSON.parse((await body(req, 256000)).toString());
        try {
          const result = await multicaUI.handle(
            ctx,
            endpoint.slice("/app/extensions/multica".length),
            method,
            data,
            (operation) => management.require(operation),
          );
          return json(res, 200, result);
        } catch (error) {
          return json(res, error.status || 502, {
            error: error.message,
            code: error.code || "EXTENSION_ERROR",
            outcome: error.outcome || "not_submitted",
          });
        }
      }
      const thumbnail = endpoint.match(
        /^\/app\/attachments\/([a-f0-9-]{36})\/thumbnail$/i,
      )?.[1];
      if (thumbnail && method === "GET") {
        const workspace = req.headers["x-workspace-id"];
        await authorizeWorkspace(session, workspace);
        const controller = new AbortController();
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(20000),
        ]);
        res.on("close", () => controller.abort());
        const metadata = await nativePort(session, workspace, {
          signal,
        }).attachment(thumbnail);
        const data = await thumbnails.read({
          user: session.user.id,
          workspace,
          id: thumbnail,
          metadata,
          signal,
          download: () =>
            transport.downloadAttachment(session, workspace, thumbnail, {
              signal,
            }),
        });
        return sendBuffer(
          req,
          res,
          200,
          { "Content-Type": "image/webp", "Cache-Control": "no-store" },
          data,
        );
      }
      if (endpoint.startsWith("/app/runtime-files/")) {
        if (
          endpoint === "/app/runtime-files/settings" ||
          endpoint.startsWith("/app/runtime-files/settings/")
        ) {
          const data =
            method === "POST"
              ? JSON.parse((await body(req, 8192)).toString())
              : {};
          return await fileDirectorySettings.handle(
            req,
            res,
            session,
            url,
            data,
          );
        }
        if (endpoint !== "/app/runtime-files/query")
          return json(res, 404, { error: "文件接口不存在" });
        const data =
          method === "POST"
            ? JSON.parse((await body(req, 8192)).toString())
            : {};
        return await runtimeFiles.handle(req, res, session, data);
      }
      if (endpoint === "/app/vnc/sessions" && method === "POST") {
        const workspace = req.headers["x-workspace-id"];
        if (!UUID.test(workspace || ""))
          return json(res, 400, { error: "请选择工作区" });
        return json(
          res,
          201,
          await vnc.issue(
            req,
            session,
            workspace,
            JSON.parse((await body(req, 4096)).toString()),
          ),
        );
      }
      const contextTask = endpoint.match(
        /^\/app\/tasks\/([a-f0-9-]{36})\/context$/i,
      )?.[1];
      if (contextTask && method === "GET") {
        const workspace = req.headers["x-workspace-id"];
        await authorizeWorkspace(session, workspace);
        // Empty forward read checks native task access without downloading its transcript.
        const permission = await nativePort(session, workspace).checkTaskAccess(
          contextTask,
        );
        if (!Array.isArray(permission))
          throw Error("Invalid task permission response");
        const rows = await generationMetrics.rows(
          session.user.id,
          workspace,
          contextTask,
        );
        return json(res, 200, {
          task_id: contextTask,
          context: latestContextUsage(rows),
        });
      }
      if (endpoint === "/app/quota" || endpoint === "/app/quota/refresh") {
        if (
          (endpoint === "/app/quota" && method !== "GET") ||
          (endpoint === "/app/quota/refresh" && method !== "POST")
        )
          return json(res, 405, { error: "不支持此操作" });
        const workspace = req.headers["x-workspace-id"];
        await authorizeWorkspace(session, workspace);
        return json(
          res,
          200,
          await quotaService.snapshots(session.user.id, workspace, {
            refresh: method === "POST",
          }),
        );
      }
      if (endpoint === "/app/chat/autocomplete" && method === "POST") {
        const workspace = req.headers["x-workspace-id"];
        await authorizeWorkspace(session, workspace);
        const input = completionInput(
          JSON.parse((await body(req, 65536)).toString()),
        );
        const controller = new AbortController();
        const close = () => controller.abort();
        res.once("close", close);
        if (res.destroyed) {
          controller.abort();
          return;
        }
        try {
          const call = (p, init) =>
            readUpstream(
              session,
              p,
              {
                ...init,
                signal: AbortSignal.any([
                  controller.signal,
                  AbortSignal.timeout(6000),
                ]),
              },
              workspace,
            );
          if (input.kind.startsWith("orca-")) {
            const grant = orcaChat?.access(session.user.id, workspace);
            if (!grant)
              return json(res, 403, { error: "无权访问此 Orca 资源。" });
            if (input.kind === "orca-bot-setup") {
              if (!orcaChat.canCreateBots?.(grant))
                return json(res, 403, { error: "无权创建 Orca Bot。" });
            } else {
              const target = await orcaChat.target(
                grant,
                input.kind.slice("orca-".length),
                input.id,
              );
              if (input.kind === "orca-direct" && target?.archived)
                return json(res, 409, { error: "此会话已归档，请先取消归档。" });
            }
          } else if (input.kind === "direct") {
            const record = await multicaGroupPort(call).session(input.id);
            if (
              record.workspace_id !== workspace ||
              record.creator_id !== session.user.id ||
              record.status === "archived" ||
              isGroupExecutionSession(record) ||
              conversations.hiddenSessions().has(input.id)
            )
              return json(res, 403, { error: "无权访问此私聊" });
          } else {
            const group = (
              await groups.handle({
                endpoint: `/app/groups/${input.id}`,
                method: "GET",
                data: {},
                user: session.user.id,
                workspace,
                upstream: call,
              })
            ).data;
            if (group.status === "archived")
              return json(res, 403, { error: "会话已归档" });
            const room = conversations.room(
              conversations.key(session.user.id, workspace, input.id),
            );
            if (room?.issue_id)
              await conversations.assertIssue(
                conversations.key(session.user.id, workspace, input.id),
                {
                  user: session.user.id,
                  workspace,
                  upstream: call,
                  port: multicaGroupPort(call),
                },
              );
          }
          const valid = () =>
            sessions.get(session.id)?.generation === session.generation &&
            session.expires > Date.now();
          if (!valid()) return json(res, 409, { error: "会话已切换" });
          const result = await chatAutocomplete.complete({
            user: session.user.id,
            workspace,
            generation: session.generation,
            input,
            signal: controller.signal,
          });
          if (!valid()) return json(res, 409, { error: "会话已切换" });
          return json(res, 200, result);
        } finally {
          res.off("close", close);
        }
      }
      if (endpoint.startsWith("/app/agent-avatar/") && method === "GET") {
        const workspace = url.searchParams.get("workspace_id");
        const id = endpoint.slice("/app/agent-avatar/".length);
        if (!UUID.test(id)) return json(res, 400, { error: "无效智能体" });
        await authorizeWorkspace(session, workspace);
        const agent = await nativePort(session, workspace).agent(id);
        const raw = agent.avatar_url;
        if (!raw || !raw.startsWith("/") || raw.startsWith("//"))
          return json(res, 404, { error: "无可用头像" });
        // Only an avatar URL from this authorized agent record, never a
        // caller-provided URL or an arbitrary attachment download proxy.
        if (!/^\/(api\/avatars|uploads)\//.test(raw))
          return json(res, 400, { error: "不支持的头像路径" });
        let response = await upstreamFetch(
          session,
          raw,
          { signal: AbortSignal.timeout(15000) },
          workspace,
        );
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const location = response.headers.get("location");
          if (!location) return json(res, 502, { error: "头像链接已失效" });
          const destination = new URL(location, target);
          if (!["https:", "http:"].includes(destination.protocol))
            return json(res, 502, { error: "无效头像链接" });
          // Signed storage redirects carry their own capability. Never forward
          // the user's bearer credential to the storage origin.
          response =
            destination.origin === target.origin
              ? await upstreamFetch(
                  session,
                  destination.pathname + destination.search,
                  { signal: AbortSignal.timeout(15000) },
                  workspace,
                )
              : await fetch(destination, {
                  redirect: "error",
                  signal: AbortSignal.timeout(15000),
                });
        }
        const mime = response.headers.get("content-type") || "";
        if (
          !response.ok ||
          !/^image\/(png|jpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)(;|$)/i.test(
            mime,
          )
        )
          return json(res, response.ok ? 415 : response.status, {
            error: "头像加载失败",
          });
        return sendBuffer(
          req,
          res,
          200,
          { "Content-Type": mime, "Cache-Control": "no-store" },
          Buffer.from(await response.arrayBuffer()),
        );
      }
      // Multica uploaded avatars are relative to its API origin. Resolve only
      // that public asset namespace; never accept arbitrary proxy destinations.
      if (endpoint === "/app/avatar" && method === "GET") {
        const asset = url.searchParams.get("path") || "";
        if (
          !/^\/uploads\/[a-zA-Z0-9_./-]+$/.test(asset) ||
          asset.includes("..") ||
          asset.includes("//")
        )
          return json(res, 400, { error: "无效头像地址" });
        const response = await upstreamFetch(null, asset);
        const type = response.headers.get("content-type") || "";
        if (!response.ok || !type.startsWith("image/"))
          return json(res, 404, { error: "头像不存在" });
        if (Number(response.headers.get("content-length")) > 5 * 1024 * 1024) {
          await response.body?.cancel();
          return json(res, 413, { error: "头像过大" });
        }
        const chunks = [];
        let size = 0;
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > 5 * 1024 * 1024)
            return json(res, 413, { error: "头像过大" });
          chunks.push(chunk);
        }
        return sendBuffer(
          req,
          res,
          200,
          {
            "Content-Type": type,
            "Cache-Control": "private, max-age=300",
            "Content-Security-Policy": "default-src 'none'; sandbox",
          },
          Buffer.concat(chunks),
        );
      }
      if (
        [
          "/app/autopilot-feed",
          "/app/autopilot-report",
          "/app/autopilot-read",
        ].includes(endpoint)
      ) {
        const workspace = req.headers["x-workspace-id"];
        await authorizeWorkspace(session, workspace);
        const read = (p, meta = false) =>
          readUpstream(session, p, undefined, workspace, meta);
        const auth = { user: session.user.id, workspace, read };
        if (endpoint === "/app/autopilot-feed" && method === "GET")
          return json(
            res,
            200,
            await autopilotAccount.feed({
              ...auth,
              autopilot: url.searchParams.get("autopilot") || "",
              before: url.searchParams.get("before") || "",
            }),
          );
        if (endpoint === "/app/autopilot-report" && method === "GET")
          return json(
            res,
            200,
            await autopilotAccount.open({
              ...auth,
              autopilot: url.searchParams.get("autopilot"),
              id: url.searchParams.get("run"),
            }),
          );
        if (endpoint === "/app/autopilot-read" && method === "POST") {
          const data = JSON.parse((await body(req)).toString());
          const result = await autopilotAccount.open({
            ...auth,
            autopilot: data.autopilot_id,
            id: data.run_id,
            mark: true,
            expected: data.revision,
          });
          return json(res, 200, {
            id: result.id,
            revision: result.revision,
            read: true,
          });
        }
        return json(res, 405, { error: "Method not allowed" });
      }
      if (endpoint === "/app/chat-overview" && method === "GET") {
        const workspace = req.headers["x-workspace-id"];
        await authorizeWorkspace(session, workspace);
        let cached = session.overviews.get(workspace);
        if (!cached || (cached.at && Date.now() - cached.at > 15000)) {
          cached = { at: 0 };
          const entry = cached;
          entry.request = chatOverview((p) =>
            readUpstream(session, p, undefined, workspace),
          ).then((data) => {
            entry.at = Date.now();
            return data;
          });
          entry.request.catch(() => session.overviews.delete(workspace));
          session.overviews.set(workspace, entry);
        }
        return json(res, 200, await cached.request);
      }
      if (endpoint === "/app/generation-metrics/events" && method === "GET") {
        const workspace = url.searchParams.get("workspace_id");
        const tasks = [...new Set(url.searchParams.getAll("task_id"))];
        if (
          !tasks.length ||
          tasks.length > 16 ||
          tasks.some((id) => !UUID.test(id))
        )
          return json(res, 400, { error: "请选择 1 到 16 个有效任务" });
        await authorizeWorkspace(session, workspace);
        return await metricsEvents({
          req,
          res,
          metrics: generationMetrics,
          user: session.user.id,
          workspace,
          tasks,
          connections: session.connections,
          valid: () => sessions.has(session.id) && session.expires > Date.now(),
          authorize: async (task, signal) => {
            const rows = await nativePort(session, workspace, {
              signal: signal
                ? AbortSignal.any([signal, AbortSignal.timeout(10000)])
                : AbortSignal.timeout(10000),
            }).checkTaskAccess(task);
            if (!Array.isArray(rows)) throw Error("Invalid task response");
          },
        });
      }
      if (endpoint === "/app/events" && method === "GET") {
        if (
          url.searchParams.has("generation") &&
          url.searchParams.get("generation") !== session.generation
        )
          return json(res, 409, { error: "会话已切换，请重新连接" });
        const workspace = url.searchParams.get("workspace_id");
        await authorizeWorkspace(session, workspace);
        let closed = false,
          ready = false,
          unsubscribe,
          checkWorkspace;
        const queued = [];
        const scope = scopeKey(session.user.id, workspace),
          listeners = groupEvents.get(scope) || new Set();
        const send = (frame) => {
          if (
            !closed &&
            sessions.get(session.id)?.generation === session.generation &&
            session.expires > Date.now()
          ) {
            if (ready) res.write(frame);
            else queued.push(frame);
          }
        };
        const close = () => {
          if (closed) return;
          closed = true;
          clearInterval(ping);
          clearInterval(checkWorkspace);
          unsubscribe?.();
          res.end();
          session.connections.delete(close);
          listeners.delete(send);
          if (!listeners.size) groupEvents.delete(scope);
        };
        const ping = setInterval(() => send(": heartbeat\n\n"), 15000);
        unsubscribe = await transport.subscribe(
          session,
          workspace,
          (frame) => send(`data: ${JSON.stringify(frame)}\n\n`),
          close,
        );
        if (closed) {
          unsubscribe();
          return;
        }
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-store",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        res.write(": connected\n\n");
        ready = true;
        for (const frame of queued) res.write(frame);
        groupEvents.set(scope, listeners);
        listeners.add(send);
        if (orcaChat)
          checkWorkspace = setInterval(() => {
            void authorizeWorkspace(session, workspace).catch(close);
          }, 20000);
        session.connections.add(close);
        req.on("close", close);
        return;
      }
      if (
        endpoint === "/app/results" ||
        endpoint.startsWith("/app/groups") ||
        endpoint === "/app/project-views"
      ) {
        const workspace = req.headers["x-workspace-id"];
        await authorizeWorkspace(session, workspace);
        const requestJSON =
          method === "GET" || method === "DELETE"
            ? {}
            : JSON.parse((await body(req, 2 * 1024 * 1024)).toString());
        if (
          !requestJSON ||
          typeof requestJSON !== "object" ||
          Array.isArray(requestJSON)
        )
          return json(res, 400, { error: "请求内容格式无效" });
        const available = () =>
          [...sessions.values()]
            .reverse()
            .filter(
              (value) =>
                value.connectionId === session.connectionId &&
                value.user.id === session.user.id &&
                value.expires > Date.now(),
            );
        const checked = async () => {
          const current = sessions.get(session.id);
          if (current?.expires > Date.now()) return current;
          let denied;
          // A fresh login or restored session may never have opened this workspace.
          // Validate candidates upstream before using them for background work.
          for (const candidate of available()) {
            try {
              await authorizeWorkspace(candidate, workspace);
              return candidate;
            } catch (error) {
              if (error.status === 401)
                error = await authenticationFailure(candidate, error);
              if (error.status === 403) denied = error;
              else if (error.status !== 401) throw error;
            }
          }
          if (denied) throw denied;
          throw Object.assign(Error(GROUP_SYNC_LOGIN_REQUIRED), {
            status: 401,
          });
        };
        const scopedRead = async (p, init, meta = false) => {
          // Bound attempts to the sessions present at the start of this read.
          // Native writes are never replayed automatically.
          for (let remaining = sessions.size + 1; remaining > 0; remaining--) {
            const selected = await checked();
            try {
              return await readUpstream(selected, p, init, workspace, meta);
            } catch (error) {
              if (error.status !== 401) throw error;
              error = await authenticationFailure(selected, error);
              if (error.status !== 401) throw error;
              if (!available().length) throw error;
              if (init?.method && !["GET", "HEAD"].includes(init.method)) {
                error.recoverableAuth = true;
                throw error;
              }
              if (remaining === 1) throw error;
            }
          }
        };
        const call = (p, init) => scopedRead(p, init);
        const page = (p) => scopedRead(p, undefined, true);
        const resultScope = scopeKey(session.user.id, workspace);
        if (endpoint === "/app/results") {
          if (!["GET", "POST"].includes(method))
            return json(res, 405, { error: "不支持此操作" });
          const valid = () =>
            sessions.get(session.id)?.generation === session.generation &&
            session.expires > Date.now();
          const goal = async (room) => {
            const grant = orcaChat?.access(session.user.id, workspace);
            if (!grant || !valid()) throw Error("无权访问目标");
            return orcaChat.handle(
              grant,
              room.slice(4) + "/goal",
              "GET",
              {},
              null,
              () => {
                if (!valid()) throw Error("登录失效");
              },
            );
          };
          return json(res, 200, {
            continuous: readers?.has(resultScope),
            ...(await results.handle(
              resultScope,
              { workspace, user: session.user.id, read: call, valid, goal },
              method === "POST" ? requestJSON : null,
            )),
          });
        }
        conversations.remember(session.user.id, workspace, call, page);
        if (Object.hasOwn(requestJSON, "automations")) {
          const id = endpoint.match(/^\/app\/groups\/([a-f0-9-]+)$/)?.[1];
          if (
            !id ||
            !conversations.room(
              conversations.key(session.user.id, workspace, id),
            )
          )
            return json(res, 409, {
              error: "请先升级群记录，再关联自动化结果",
            });
        }
        const oldLane = endpoint.match(/^\/app\/groups\/([a-f0-9-]+)\/lane$/);
        if (
          oldLane &&
          conversations.room(
            conversations.key(session.user.id, workspace, oldLane[1]),
          )
        )
          return json(res, 409, {
            error:
              "群聊已升级为 Issue 记录，请刷新页面后发送，避免绕过群历史保存。",
          });
        const roomRoute = endpoint.match(
          /^\/app\/groups\/([a-f0-9-]+)\/(conversation|enable|messages|prepare|memory|sync|read|orca-goal|automations(?:\/sync)?|messages\/[^/]+\/handoffs|turns\/[^/]+\/(?:retry|cancel|stop-chain|edit|edit-draft))$/,
        );
        if (roomRoute) {
          const group = (
            await groups.handle({
              endpoint: `/app/groups/${roomRoute[1]}`,
              method: "GET",
              data: {},
              user: session.user.id,
              workspace,
            })
          ).data;
          const result = await conversations.handle({
            user: session.user.id,
            workspace,
            group,
            upstream: call,
            page,
            action: roomRoute[2],
            method,
            data: requestJSON,
            query: url.searchParams,
          });
          if (method !== "GET" && roomRoute[2] !== "read")
            notifyGroups(session.user.id, workspace, group.id);
          return json(res, result.status, result.data);
        }
        const configRequest = {
          endpoint,
          method,
          data: requestJSON,
          user: session.user.id,
          workspace,
          upstream: call,
        };
        const configGroup = method === "PATCH" && endpoint.match(/^\/app\/groups\/([a-f0-9-]+)$/)?.[1];
        const currentGroup = configGroup && orcaChat && (await groups.handle({ ...configRequest, method: "GET", data: {} })).data;
        const serialize = currentGroup && (currentGroup.members?.some((member) => member.source === "orca") ||
          (Array.isArray(requestJSON.members) && requestJSON.members.some((member) => member?.source === "orca")));
        const result = serialize
          ? await conversations.roomAction(
            conversations.key(session.user.id, workspace, configGroup),
            () => groups.handle(configRequest),
          )
          : await groups.handle(configRequest);
        if (endpoint === "/app/groups" && method === "POST")
          result.data = await conversations.enable({
            user: session.user.id,
            workspace,
            group: result.data,
            upstream: call,
            page,
          });
        else if (
          /^\/app\/groups(?:\/[a-f0-9-]+)?$/.test(endpoint) &&
          ["GET", "PATCH"].includes(method)
        ) {
          for (const group of Array.isArray(result.data)
            ? result.data
            : [result.data])
            if (
              group.issue_id &&
              !conversations.room(
                conversations.key(session.user.id, workspace, group.id),
              )
            )
              await conversations.enable({
                user: session.user.id,
                workspace,
                group,
                upstream: call,
                page,
              });
          result.data = Array.isArray(result.data)
            ? result.data.map((g) =>
                conversations.decorate(g, session.user.id, workspace),
              )
            : conversations.decorate(result.data, session.user.id, workspace);
        }
        if (method !== "GET" && endpoint !== "/app/groups/links")
          notifyGroups(session.user.id, workspace, result.data?.id);
        return json(res, result.status, result.data);
      }
      return await multicaHTTP(req, res, session, url, media);
    } catch (error) {
      if (res.headersSent) return res.destroy();
      error = await authenticationFailure(session, error);
      const status = error.status || (error instanceof SyntaxError ? 400 : 502);
      json(res, status, {
        ...(error instanceof OrcaError && { code: error.code, outcome: error.outcome }),
        error:
          status === 502
            ? endpoint.startsWith("/app/runtime-files/")
              ? "文件服务暂时无法连接后端，请稍后重试。"
              : "暂时无法连接 Multica，请稍后重试。发送结果不明时请先刷新历史核对。"
            : error.message,
      });
    }
  };
  // Each listener shares sessions, the serialized config store and one dispatch
  // engine. Never create independent gateways against the same data files.
  const listeners = new Set();
  let closing = false;
  let finish, fail;
  const gatewayClosed = new Promise((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  const createListener = () => {
    if (closing) throw Error("Gateway is closing");
    const server = createServer(handler);
    server.on(
      "upgrade",
      (req, socket, head) => void vnc.upgrade(req, socket, head, server),
    );
    listeners.add(server);
    server.createListener = createListener;
    server.gatewayClosed = gatewayClosed;
    server.on("close", () => {
      vnc.closeListener(server);
      listeners.delete(server);
      if (listeners.size || closing) return;
      closing = true;
      vnc.close();
      results.close();
      Promise.resolve(monitor?.close())
        .then(() => {
          readers?.close();
          orcaChat?.close();
          sessions.close();
          return conversations.close();
        })
        .then(finish, fail);
    });
    return server;
  };
  return createListener();
}
