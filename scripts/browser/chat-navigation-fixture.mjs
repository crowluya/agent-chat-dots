// Built-app frontend fixture only. No production credentials, storage or Agents.
// Adds the application management bootstrap to the existing native UI fixture.
import { createServer } from "node:http";
import { Readable } from "node:stream";

process.argv.push("--history-navigation");
await import("./mobile-fixture-server.mjs");
const upstream = "http://127.0.0.1:4484";
let hourlyGateway, hourlyOrigin, hourlyCookie, hourlyDir;
if (process.argv.includes("--hourly-gateway")) {
  const { createGateway } = await import("../../server/gateway.mjs");
  const { mkdtemp } = await import("node:fs/promises");
  hourlyDir = await mkdtemp(
    new URL("../../.local/hourly-native-", import.meta.url),
  );
  hourlyGateway = createGateway({
    upstream,
    storePath: hourlyDir + "/groups.json",
  });
  await new Promise((resolve) => hourlyGateway.listen(0, "127.0.0.1", resolve));
  hourlyOrigin = `http://127.0.0.1:${hourlyGateway.address().port}`;
  const login = await fetch(hourlyOrigin + "/app/login/pat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Agent-Chat": "1" },
    body: JSON.stringify({ token: "mul_hourly_fixture" }),
  });
  if (!login.ok) throw Error("Isolated hourly gateway login failed");
  hourlyCookie = login.headers.get("set-cookie").split(";")[0];
}
const completion = process.argv.includes("--chat-completion")
  ? await import("./chat-completion-fixture.mjs")
  : null;
const largePreview = process.argv.includes("--large-preview")
  ? await import("./large-preview-fixture.mjs")
  : null;
const imageCache = process.argv.includes("--image-cache")
  ? await import("./image-cache-fixture.mjs")
  : null;
const readingPreview = process.argv.includes("--preview-reading")
  ? await import("./preview-reading-fixture.mjs")
  : null;
const groupStream = process.argv.includes("--group-stream")
  ? await import("./group-stream-fixture.mjs")
  : null;
const prefetch = process.argv.includes("--chat-prefetch")
  ? await import("./chat-prefetch-fixture.mjs")
  : null;
const identity = {
  connectionId: process.argv.includes("--chat-handoff")
    ? "handoff-fixture"
    : prefetch
      ? "prefetch-fixture"
      : "navigation-fixture",
  principalId: "qa-user",
  generation: process.argv.includes("--group-stream")
    ? `group-stream-${Date.now()}`
    : "navigation-fixture-session",
};
const scopeId = "11111111-1111-4111-8111-111111111111";
const context = { ...identity, scopeId };
const capabilities = Object.fromEntries(
  [
    "extensions.multica",
    "resources.events",
    "agents.read",
    "projects.read",
  ].map((k) => [k, { available: true }]),
);
const reads = [];
let bootDelay = 0,
  startupDelay = 0,
  sessionGeneration = "";
let delay = 0,
  directStatus = 200,
  groupStatus = 200;
const streams = new Set();
const json = (res, value, status = 200) => {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(value));
};
const get = async (p) => (await fetch(upstream + p)).json();
const ref = (kind, id) => ({
  connectionId: identity.connectionId,
  scopeId,
  kind,
  id,
});
const profiles = async () =>
  (await get("/api/agents")).map((a) => ({
    ...a,
    ref: ref("agent", a.id),
    instructions: null,
    ownerId: "qa-user",
    archivedAt: null,
    avatarUrl: null,
  }));
const projects = async () =>
  (await get("/api/projects")).projects.map((p) => ({
    ...p,
    ref: ref("project", p.id),
    issueCount: p.issue_count,
    doneCount: p.done_count,
    updatedAt: p.updated_at,
  }));
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost"),
    p = url.pathname;
  try {
    if (p === "/__qa/chat-navigation") {
      if (url.searchParams.has("startupDelay"))
        startupDelay = Number(url.searchParams.get("startupDelay"));
      if (url.searchParams.has("sessionGeneration"))
        sessionGeneration = url.searchParams.get("sessionGeneration");
      if (url.searchParams.has("bootDelay"))
        bootDelay = Number(url.searchParams.get("bootDelay"));
      if (url.searchParams.has("generation")) {
        identity.generation = url.searchParams.get("generation");
        context.generation = identity.generation;
      }
      if (url.searchParams.has("delay"))
        delay = Number(url.searchParams.get("delay"));
      if (url.searchParams.has("directStatus"))
        directStatus = Number(url.searchParams.get("directStatus"));
      if (url.searchParams.has("groupStatus"))
        groupStatus = Number(url.searchParams.get("groupStatus"));
      return json(res, { reads });
    }
    if (p.startsWith("/api/") || p.startsWith("/app/")) {
      const row = {
        path: req.url,
        method: req.method,
        at: Date.now(),
        workspace: req.headers["x-workspace-id"],
      };
      reads.push(row);
      if (reads.length > 3000) reads.shift();
      res.on("close", () => {
        row.end = Date.now();
        row.finished = res.writableFinished;
      });
    }
    if (
      groupStream &&
      (await groupStream.handle(req, res, url, (event) => {
        const frame = `data: ${JSON.stringify({ type: "extension.event", context, extension: "multica", event })}\n\n`;
        for (const stream of streams) stream.write(frame);
      }))
    )
      return;
    if (
      prefetch &&
      (await prefetch.handle(req, res, url, {
        get,
        json,
        emit: (event) => {
          const frame = `data: ${JSON.stringify({ type: "extension.event", context, extension: "multica", event })}\n\n`;
          for (const stream of streams) stream.write(frame);
        },
      }))
    )
      return;
    if (completion && (await completion.handle(req, res, url))) return;
    if (readingPreview && (await readingPreview.handle(req, res, url))) return;
    if (largePreview && (await largePreview.handle(req, res, url))) return;
    if (imageCache && (await imageCache.handle(req, res, url))) return;
    if (startupDelay && ["/app/session", "/app/management/session"].includes(p))
      await new Promise((r) => setTimeout(r, startupDelay));
    if (p === "/app/orca/unread/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("data: {}\n\n");
      streams.add(res);
      res.on("close", () => streams.delete(res));
      return;
    }
    if (p === "/app/runtime-files/query")
      return json(res, {
        configured: false,
        machine: "fixture-machine",
        runtime_id: "runtime-fixture",
        binding_version: "1",
        roots: [],
      });
    if (p === "/app/results")
      return json(res, {
        events: [],
        watches: [],
        settings: {},
        continuous: true,
      });
    if (p === "/app/session")
      return json(res, {
        ...(await get("/app/session")),
        identity: {
          ...identity,
          generation: sessionGeneration || identity.generation,
        },
      });
    if (p === "/app/management/session")
      return json(res, {
        identity,
        legacyStorageConnectionId: null,
        capabilities,
        scopes: [{ id: scopeId, name: "聊天导航隔离验证", slug: "navigation" }],
      });
    if (
      bootDelay &&
      [
        "/app/management/bootstrap",
        "/app/extensions/multica/bootstrap",
      ].includes(p)
    )
      await new Promise((r) => setTimeout(r, bootDelay));
    if (p === "/app/management/bootstrap")
      return json(res, {
        context,
        capabilities,
        agents: await profiles(),
        projects: await projects(),
      });
    if (p === "/api/runtimes" && process.argv.includes("--runtime-icons"))
      return json(
        res,
        [
          "claude",
          "codex",
          "opencode",
          "devin",
          "hermes",
          "kimi",
          "dsh",
          "cursor",
          "gemini",
          "qwen",
          "grok",
          "copilot",
          "kiro",
          "qoder",
          "traecli",
          "codebuddy",
          "pi",
          "openclaw",
          "antigravity",
          "unknown",
        ].map((provider, index) => ({
          id: `runtime-icon-${index}`,
          name: provider,
          provider,
          status: index % 2 ? "offline" : "online",
          device_info: "Isolated icon QA",
        })),
      );
    if (p === "/app/extensions/multica/bootstrap")
      return json(res, {
        agents: await get("/api/agents"),
        runtimes: process.argv.includes("--runtime-icons")
          ? [
              "claude",
              "codex",
              "opencode",
              "devin",
              "hermes",
              "kimi",
              "dsh",
              "cursor",
              "gemini",
              "qwen",
              "grok",
              "copilot",
              "kiro",
              "qoder",
              "traecli",
              "codebuddy",
              "pi",
              "openclaw",
              "antigravity",
              "unknown",
            ].map((provider, index) => ({
              id: `runtime-icon-${index}`,
              name: provider,
              provider,
              status: index % 2 ? "offline" : "online",
              device_info: "Isolated icon QA",
            }))
          : await get("/api/runtimes"),
      });
    if (p === "/app/management/agents" || p === "/app/management/projects") {
      const items = p.endsWith("agents") ? await profiles() : await projects();
      return json(res, {
        items,
        total: items.length,
        nextCursor: null,
        coverage: "complete",
      });
    }
    if (p === "/app/management/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
      });
      res.write(
        `data: ${JSON.stringify({ type: "connection.ready", context })}\n\n`,
      );
      streams.add(res);
      res.on("close", () => streams.delete(res));
      return;
    }
    const direct = /\/messages\/page$/.test(p),
      group = p.endsWith("/conversation");
    if (
      delay &&
      (direct || group || p === "/api/chat/sessions" || p === "/app/groups")
    )
      await new Promise((r) => setTimeout(r, delay));
    const status = direct ? directStatus : group ? groupStatus : 200;
    if (status !== 200) return json(res, { error: "隔离同步失败" }, status);
    const throughGateway = hourlyGateway && p === "/api/dashboard/usage/hourly";
    const response = await fetch(
      (throughGateway ? hourlyOrigin : upstream) + req.url,
      {
        method: req.method,
        ...(req.method !== "GET" && req.method !== "HEAD"
          ? { body: Readable.toWeb(req), duplex: "half" }
          : {}),
        headers: {
          ...(throughGateway ? { Cookie: hourlyCookie } : {}),
          "Content-Type": req.headers["content-type"] || "application/json",
          ...(req.headers["x-workspace-id"]
            ? { "X-Workspace-ID": req.headers["x-workspace-id"] }
            : {}),
        },
      },
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) Readable.fromWeb(response.body).pipe(res);
    else res.end();
  } catch (error) {
    if (!res.headersSent) json(res, { error: error.message }, 500);
    else res.end();
  }
});
server.listen(4485, "127.0.0.1", () =>
  console.log("Navigation fixture http://127.0.0.1:4485"),
);
process.on("SIGTERM", async () => {
  for (const stream of streams) stream.end();
  server.closeAllConnections();
  server.close();
  if (hourlyGateway) {
    hourlyGateway.closeAllConnections();
    await new Promise((resolve) => hourlyGateway.close(resolve));
    const { rm } = await import("node:fs/promises");
    await rm(hourlyDir, { recursive: true, force: true });
  }
});
