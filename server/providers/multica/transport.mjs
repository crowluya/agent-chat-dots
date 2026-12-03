// The sole Multica HTTP/authentication/version boundary. No retries for writes.
import { invalidNativeJSON } from "./response-error.mjs";
export function multicaTransport({
  target,
  expectedVersion,
  compatibleVersions = [],
  resolveSession = (session) => session,
  commitRenewal = () => false,
  now = Date.now,
  onVersionNotice = () => {},
}) {
  const direct = (session, endpoint, init = {}, workspace) =>
    fetch(new URL(endpoint, target), {
      ...init,
      redirect: "manual",
      signal: init.signal || AbortSignal.timeout(30000),
      headers: {
        ...(session ? { Authorization: `Bearer ${session.token}` } : {}),
        ...(workspace ? { "X-Workspace-ID": workspace } : {}),
        "X-Client-Platform": "agent-chat-sol",
        "Accept-Encoding": "identity",
        ...init.headers,
      },
    });
  const renewals = new Map();
  const renew = async (input) => {
    const session = resolveSession(input);
    if (!session?.id || session.authKind !== "session") return session;
    const state = renewals.get(session.id) || {
      after: 0,
      failures: 0,
      promise: null,
    };
    renewals.set(session.id, state);
    if (state.promise) {
      await state.promise;
      return resolveSession(input);
    }
    if (now() < state.after) return session;
    const token = session.token;
    state.promise = (async () => {
      await Promise.resolve();
      try {
        const response = await direct(session, "/api/auth/refresh", {
          method: "POST",
          signal: AbortSignal.timeout(10000),
        });
        if ([400, 404, 405].includes(response.status)) {
          state.after = now() + 30 * 60_000;
          await response.body?.cancel();
          return;
        }
        if (!response.ok) {
          await response.body?.cancel();
          throw Error();
        }
        const row = await response.json();
        if (
          typeof row.renewed !== "boolean" ||
          !Number.isFinite(row.check_again_in_seconds) ||
          row.check_again_in_seconds <= 0
        )
          throw Error();
        if (row.renewed) {
          if (
            typeof row.token !== "string" ||
            !row.token ||
            row.token.length > 16384 ||
            /^(mul_|mat_|mcn_)/.test(row.token)
          )
            throw Error();
          const checked = await direct({ token: row.token }, "/api/me", {
            signal: AbortSignal.timeout(10000),
          });
          const user = checked.ok ? await checked.json() : null;
          if (user?.id !== session.user.id) throw Error();
          if (!commitRenewal(session, token, row.token)) return;
        }
        state.failures = 0;
        state.after =
          now() +
          Math.min(7 * 86400, Math.max(1, row.check_again_in_seconds)) * 1000;
      } catch {
        state.after =
          now() + Math.min(30_000, 1000 * 2 ** Math.min(state.failures++, 5));
        // A refresh failure is not an authentication verdict. Do not replay
        // the user's operation or discard a still-valid credential.
      } finally {
        state.promise = null;
      }
    })();
    await state.promise;
    return resolveSession(input);
  };
  const fetchNative = async (session, endpoint, init = {}, workspace) =>
    direct(session ? await renew(session) : null, endpoint, init, workspace);
  const reviewedVersions = [expectedVersion, ...compatibleVersions].filter(
    Boolean,
  );
  let compatibility = {
    mode: "advisory",
    status: "unchecked",
    backendVersion: null,
    reviewedVersions,
    selectedDayHourlyUsageSupported: false,
  };
  let versionFlight = null,
    versionAfter = 0,
    lastNotice = "";
  // Version labels are diagnostics, not permission or API contract checks.
  // Do not delay a user operation or turn config failures into write failures.
  const verifyVersion = () => {
    if (!expectedVersion || versionFlight || now() < versionAfter)
      return compatibility;
    versionAfter = now() + 60_000;
    versionFlight = (async () => {
      let next;
      try {
        const response = await direct(null, "/api/config", {
          signal: AbortSignal.timeout(2000),
        });
        const config = await response.json();
        if (
          !response.ok ||
          !config ||
          typeof config !== "object" ||
          Array.isArray(config)
        )
          throw Error("Config unavailable");
        const version =
          typeof config.server_version === "string"
            ? config.server_version.slice(0, 128)
            : null;
        next = {
          mode: "advisory",
          status: reviewedVersions.includes(version)
            ? "reviewed"
            : "unverified",
          backendVersion: version,
          reviewedVersions,
          selectedDayHourlyUsageSupported:
            config.selected_day_hourly_usage_supported === true,
        };
      } catch {
        next = {
          mode: "advisory",
          status: "unavailable",
          backendVersion: null,
          reviewedVersions,
          selectedDayHourlyUsageSupported: false,
        };
      }
      compatibility = next;
      const signature = JSON.stringify([next.status, next.backendVersion]);
      if (next.status !== "reviewed" && signature !== lastNotice) {
        lastNotice = signature;
        try {
          onVersionNotice({
            ...next,
            message:
              next.status === "unavailable"
                ? "暂时无法读取后端版本，已继续请求。"
                : `后端版本 ${next.backendVersion || "未提供"} 尚未核对，已继续请求。`,
          });
        } catch {
          /* Diagnostics never block an operation. */
        }
      } else if (next.status === "reviewed") lastNotice = "";
    })().finally(() => {
      versionFlight = null;
    });
    return compatibility;
  };
  const inspectVersion = async () => {
    verifyVersion();
    await versionFlight;
    return compatibility;
  };
  const read = async (session, endpoint, init, workspace, meta = false) => {
    if (
      endpoint.startsWith("/api/") &&
      init?.method &&
      !["GET", "HEAD"].includes(init.method)
    )
      await verifyVersion();
    const response = await fetchNative(session, endpoint, init, workspace);
    const data =
      response.status === 204
        ? null
        : await response.json().catch(() => {
            throw invalidNativeJSON(response.status);
          });
    if (!response.ok)
      throw Object.assign(Error(data?.error || "Multica 请求失败"), {
        status: response.status,
      });
    return meta
      ? { data, headers: Object.fromEntries(response.headers) }
      : data;
  };
  const currentUser = (session) => read(session, "/api/me");
  const authenticate = async (data, method) => {
    let token = data.token;
    if (method === "verify-code") {
      const login = await read(null, "/auth/verify-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: data.email, code: data.code }),
      });
      token = login.token;
    } else if (typeof token !== "string" || !token.startsWith("mul_"))
      throw Object.assign(Error("请输入普通用户的 Personal Access Token"), {
        status: 400,
      });
    if (typeof token !== "string" || !token || token.startsWith("mat_"))
      throw Object.assign(Error("不支持 Agent 任务凭据登录"), { status: 400 });
    return {
      token,
      user: await currentUser({ token }),
      authKind: method === "verify-code" ? "session" : "pat",
    };
  };
  const sendCode = async (email) => {
    const response = await fetchNative(null, "/auth/send-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    return {
      status: response.status,
      data: await response.json().catch(() => ({ error: "发送验证码失败" })),
    };
  };
  const subscribe = async (session, scopeId, onMessage, onClose) => {
    const scopes = await read(session, "/api/workspaces");
    const scope = scopes.find((item) => item.id === scopeId);
    if (!scope) throw Object.assign(Error("无权访问此工作区"), { status: 403 });
    const endpoint = new URL("/ws", target);
    endpoint.protocol = target.protocol === "https:" ? "wss:" : "ws:";
    endpoint.searchParams.set("workspace_slug", scope.slug);
    const socket = new WebSocket(endpoint);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      socket.close();
      onClose();
    };
    const timeout = setTimeout(close, 12000);
    socket.addEventListener("open", () =>
      socket.send(
        JSON.stringify({ type: "auth", payload: { token: session.token } }),
      ),
    );
    socket.addEventListener("message", ({ data }) => {
      try {
        const frame = JSON.parse(String(data));
        if (frame.type === "auth_ack") clearTimeout(timeout);
        if (!closed) onMessage(frame);
      } catch {
        /* Never log an untrusted frame or credentials. */
      }
    });
    socket.addEventListener("error", close);
    socket.addEventListener("close", close);
    return close;
  };
  return {
    scopes: (session, options) => read(session, "/api/workspaces", options),
    downloadAttachment: (session, scopeId, attachmentId, options) =>
      fetchNative(
        session,
        `/api/attachments/${encodeURIComponent(attachmentId)}/download`,
        options,
        scopeId,
      ),
    subscribe,
    forgetSession: (id) => renewals.delete(id),
    fetchNative,
    verifyVersion,
    inspectVersion,
    read,
    authenticate,
    currentUser,
    sendCode,
  };
}
