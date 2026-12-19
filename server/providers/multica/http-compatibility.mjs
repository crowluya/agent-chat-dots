import { Readable, Transform } from "node:stream";
import { invalidNativeJSON } from "./response-error.mjs";
import { isGroupExecutionSession } from "./group-port.mjs";
const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
const MAX_UPLOAD = 32 * 1024 * 1024;
function allowedApi(p, method) {
  // Core mutations must use validated application/provider contracts. Existing
  // chat cards may still read their native execution-specific resource views.
  if (/^\/api\/(agents|projects|issues)(\/|$)/.test(p) && method !== "GET")
    return false;
  if (
    method === "GET" &&
    ["/api/config", "/api/me", "/api/workspaces"].includes(p)
  )
    return true;
  if (/^\/api\/workspaces\/[\da-f-]+\/mcp-servers(\/[\da-f-]+)?$/.test(p))
    return ["GET", "POST", "PUT", "DELETE"].includes(method);
  if (/^\/api\/workspaces\/[\da-f-]+\/(members|runtime-profiles)$/.test(p))
    return method === "GET";
  // These are the native product resources, not account tokens, plaintext env,
  // billing, daemon endpoints, or runtime administration.
  if (
    /^\/api\/(chat|agents|squads|projects|issues|skills|mcp-servers|autopilots|inbox|labels|properties|dashboard|issue-statuses|working-agents|agent-activity-30d|agent-run-counts)(\/|$)/.test(
      p,
    )
  ) {
    if (/(\/env|\/credential|\/credentials|\/tokens)(\/|$)/.test(p))
      return false;
    return ["GET", "POST", "PATCH", "PUT", "DELETE"].includes(method);
  }
  if (
    /^\/api\/runtimes(\/[\da-f-]+)?(\/(usage(\/(by-agent|by-hour))?|activity))?$/.test(
      p,
    )
  )
    return method === "GET";
  if (/^\/api\/tasks\/[\da-f-]+\/messages$/.test(p)) return method === "GET";
  if (/^\/api\/tasks\/[\da-f-]+\/cancel$/.test(p)) return method === "POST";
  if (p === "/api/upload-file") return method === "POST";
  if (/^\/api\/attachments\/[\da-f-]+(\/(download|content))?$/.test(p))
    return (
      ["GET", "DELETE"].includes(method) &&
      (!p.endsWith("/download") || method === "GET")
    );
  return false;
}

// Compatibility HTTP boundary for the existing Multica-only chat/runtime/tools UI.
// Shared management and group engines use concrete application/extension methods.
export function createMulticaCompatibility({
  transport,
  authorizeWorkspace,
  authenticationFailure,
  generationMetrics,
  hiddenSessions,
  onChatSent,
  body,
  json,
  sendBuffer,
}) {
  const { fetchNative: upstreamFetch, verifyVersion } = transport;
  const uploads = new Map();
  let uploadCount = 0;
  return async (req, res, session, url, media) => {
    const endpoint = url.pathname,
      method = req.method,
      api = endpoint.startsWith("/api/");
    if (
      (!api || !allowedApi(endpoint, method)) &&
      !(media && ["GET", "HEAD"].includes(method))
    )
      return json(res, 404, { error: "此接口未对应用开放" });
    if (url.searchParams.has("token") || url.searchParams.has("access_token"))
      return json(res, 400, { error: "凭据不能放在 URL 中" });
    const workspace = media
      ? url.searchParams.get("workspace_id")
      : req.headers["x-workspace-id"];
    if (media) await authorizeWorkspace(session, workspace);
    const workspaceInPath = endpoint.match(
      /^\/api\/workspaces\/([\da-f-]+)\//,
    )?.[1];
    if (workspaceInPath && workspaceInPath !== workspace)
      return json(res, 400, { error: "路径与当前工作区不一致" });
    if (
      !["/api/me", "/api/workspaces", "/api/config"].includes(endpoint) &&
      !UUID.test(workspace || "")
    )
      return json(res, 400, { error: "请选择工作区" });
    if (!["GET", "HEAD"].includes(method)) await verifyVersion();
    const isUpload = endpoint === "/api/upload-file" && method === "POST";
    const uploadOwner = session.user.id;
    if (isUpload) {
      if (Number(req.headers["content-length"]) > MAX_UPLOAD) {
        req.resume();
        return json(res, 413, { error: "请求内容过大" });
      }
      if (uploadCount >= 4 || (uploads.get(uploadOwner) || 0) >= 2) {
        req.resume();
        return json(res, 429, { error: "同时上传过多，请等待当前上传完成" });
      }
      uploads.set(uploadOwner, (uploads.get(uploadOwner) || 0) + 1);
      uploadCount++;
    }
    let uploadStream, uploadError;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60000);
    res.on("close", () => controller.abort());
    try {
      let buffer;
      if (isUpload) {
        let size = 0;
        uploadStream = new Transform({
          highWaterMark: 64 * 1024,
          transform(chunk, _encoding, done) {
            size += chunk.length;
            timeout.refresh();
            if (size > MAX_UPLOAD)
              done(Object.assign(Error("请求内容过大"), { status: 413 }));
            else done(null, chunk);
          },
        });
        uploadStream.on("error", (error) => {
          uploadError = error;
          controller.abort(error);
          req.unpipe(uploadStream);
          req.resume();
        });
        req.on("aborted", () => controller.abort());
        req.pipe(uploadStream);
        buffer = uploadStream;
      } else if (!["GET", "HEAD"].includes(method))
        buffer = await body(req, 2 * 1024 * 1024);
      const headers = {};
      for (const name of ["content-type", "x-client-capabilities", "range"])
        if (req.headers[name]) headers[name] = req.headers[name];
      const response = await upstreamFetch(
        session,
        media
          ? `/api/attachments/${media[1]}/download`
          : url.pathname + url.search,
        {
          method: media ? "GET" : method,
          headers,
          body: buffer,
          ...(isUpload ? { duplex: "half" } : {}),
          signal: controller.signal,
        },
        workspace,
      ).catch((error) => {
        throw uploadError || error;
      });
      if (response.status === 401) {
        await response.body?.cancel();
        const error = await authenticationFailure(session, { status: 401 });
        return json(res, error.status, { error: error.message });
      }
      if (response.status >= 300 && response.status < 400)
        return json(res, 502, {
          error: "上游下载发生重定向，请重新获取附件链接",
        });
      const binary =
        !!media ||
        /^\/api\/attachments\/[\da-f-]+\/(download|content)$/.test(endpoint);
      if (!binary && response.status !== 204) {
        // Finish the upstream read before sending headers. A broken upstream
        // body becomes a JSON error, rather than a truncated successful JSON
        // response. Its timeout must not cut off a slow downstream download.
        let content = Buffer.from(await response.arrayBuffer());
        try {
          const data = JSON.parse(content.toString("utf8"));
          const sent = endpoint.match(
            /^\/api\/chat\/sessions\/([a-f\d-]{36})\/messages$/i,
          );
          if (sent && method === "POST" && response.ok && data?.task_id) {
            // A bookkeeping failure cannot change an accepted send into a retry.
            try {
              onChatSent?.(session.user.id, workspace, sent[1], data.task_id);
            } catch {
              console.warn(
                "Result tracking could not record the accepted chat task",
              );
            }
          }
          const metricTask = endpoint.match(
            /^\/api\/tasks\/([\da-f-]{36})\/messages$/i,
          )?.[1];
          // Native task authorization must succeed on every read, including
          // incremental reads. Metrics never grant access to a task.
          if (
            metricTask &&
            method === "GET" &&
            response.ok &&
            Array.isArray(data)
          ) {
            const metrics = await generationMetrics.rows(
              session.user.id,
              workspace,
              metricTask,
            );
            content = Buffer.from(JSON.stringify([...data, ...metrics]));
          }
          if (
            endpoint === "/api/chat/sessions" &&
            method === "GET" &&
            Array.isArray(data)
          ) {
            const hidden = hiddenSessions();
            content = Buffer.from(
              JSON.stringify(
                data.filter(
                  (s) => !hidden.has(s.id) && !isGroupExecutionSession(s),
                ),
              ),
            );
          }
        } catch {
          const error = invalidNativeJSON(response.status);
          return json(res, error.status, { error: error.message });
        }
        clearTimeout(timeout);
        return sendBuffer(
          req,
          res,
          response.status,
          {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "Server-Timing": `gateway;dur=${(performance.now() - req.appReadStarted).toFixed(1)}`,
          },
          content,
        );
      }
      const passthrough = {};
      for (const name of [
        "content-type",
        "content-disposition",
        "content-length",
        "x-timeline-truncated",
        "x-original-content-type",
        "content-range",
        "accept-ranges",
      ])
        if (
          response.headers.has(name) &&
          !(
            name === "content-length" &&
            response.headers.has("content-encoding")
          )
        )
          passthrough[name] = response.headers.get(name);
      res.writeHead(response.status, {
        ...passthrough,
        ...(media
          ? {
              "Content-Disposition": "inline",
              "Content-Security-Policy":
                "default-src 'none'; media-src 'self'; sandbox",
            }
          : {}),
        "Cache-Control": "no-store",
      });
      if (method === "HEAD") {
        await response.body?.cancel();
        res.end();
      } else if (!response.body) res.end();
      else
        await new Promise((resolve, reject) => {
          const stream = Readable.fromWeb(response.body);
          // Idle timeout, rather than total duration: slow Tailscale clients
          // may legitimately preview/download large files for over a minute.
          if (binary) stream.on("data", () => timeout.refresh());
          stream.on("error", reject);
          res.on("finish", resolve);
          res.on("close", resolve);
          stream.pipe(res);
        });
    } finally {
      clearTimeout(timeout);
      if (uploadStream) {
        req.unpipe(uploadStream);
        uploadStream.destroy();
        req.resume();
      }
      if (isUpload) {
        uploadCount--;
        const remaining = (uploads.get(uploadOwner) || 1) - 1;
        if (remaining) uploads.set(uploadOwner, remaining);
        else uploads.delete(uploadOwner);
      }
    }
  };
}
