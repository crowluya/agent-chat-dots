import { createServer } from "node:http";
import { get } from "node:http";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { WebSocketServer } from "ws";
import { createGateway } from "../../server/gateway.mjs";
export const ids = {
  workspace: "11111111-1111-4111-8111-111111111111",
  user: "22222222-2222-4222-8222-222222222222",
  agent: "33333333-3333-4333-8333-333333333333",
  runtime: "44444444-4444-4444-8444-444444444444",
  session: "55555555-5555-4555-8555-555555555555",
  other: "66666666-6666-4666-8666-666666666666",
  group: "77777777-7777-4777-8777-777777777777",
  daemon: "88888888-8888-4888-8888-888888888888",
  machine: "99999999-9999-4999-8999-999999999999",
};
const listen = (server) =>
  new Promise((r) =>
    server.listen(0, "127.0.0.1", () =>
      r(`http://127.0.0.1:${server.address().port}`),
    ),
  );
export async function filesFixture(options = {}) {
  const dir = await mkdtemp(
    path.join(
      options.wholeComputer ? process.cwd() : tmpdir(),
      "acs-files-flow-",
    ),
  );
  const root = path.join(dir, "project");
  await mkdir(root);
  await mkdir(path.join(root, "src"));
  const git = (...args) =>
    execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  git("init", "-b", "main");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "File Fixture");
  await writeFile(
    path.join(root, "src/app.ts"),
    "export const value = 1;\n// selected original\n",
  );
  await writeFile(
    path.join(root, "README.md"),
    "# File fixture\n\nRead-only **Markdown** preview.\n",
  );
  await writeFile(path.join(root, "empty.txt"), "");
  await writeFile(
    path.join(root, "README.md"),
    "# Project notes\n\nRead-only **Markdown** preview.\n\n| Module | Status |\n| --- | --- |\n| Files | Ready |\n\n```ts\nexport const readonly = true;\n```\n\n[More notes](src/notes.md)\n\n![External](https://example.invalid/never-load.png)\n\n<script>window.filesXss = true</script>\n",
  );
  await writeFile(
    path.join(root, "src/notes.md"),
    "# More notes\n\nNested Markdown works.\n",
  );
  await mkdir(path.join(root, "many"));
  await Promise.all(
    Array.from({ length: 205 }, (_, i) =>
      writeFile(
        path.join(root, "many", `item-${String(i).padStart(3, "0")}.md`),
        `# Item ${i}\n`,
      ),
    ),
  );
  git("add", ".");
  git("commit", "-m", "initial");
  await writeFile(
    path.join(root, "src/app.ts"),
    "export const value = 2;\n// selected original\n",
  );
  git("add", "src/app.ts");
  await writeFile(
    path.join(root, "src/app.ts"),
    "export const value = 3;\n// selected original\n",
  );
  await writeFile(path.join(root, "untracked.txt"), "new\n");
  const config = {
    hosts: [
      {
        id: ids.machine,
        daemon_id: ids.daemon,
        workspace_id: ids.workspace,
        label: "文件验证电脑",
        user_ids: [ids.user],
        roots: [
          {
            id: "project",
            label: "验证项目",
            path: root,
            agent_ids: [ids.agent],
          },
        ],
      },
    ],
  };
  if (options.emptyRegistry) config.hosts = [];
  const registry = path.join(dir, "files.json");
  await writeFile(registry, JSON.stringify(config));
  const stamp = new Date().toISOString();
  const agent = {
    id: ids.agent,
    name: "文件验证助手",
    description: "隔离自测，不执行真实 Agent",
    runtime_id: ids.runtime,
    status: "idle",
    model: "fixture",
    owner_id: ids.user,
    workspace_id: ids.workspace,
  };
  const runtime = {
    id: ids.runtime,
    daemon_id: ids.daemon,
    workspace_id: ids.workspace,
    name: "文件验证电脑",
    status: "online",
    provider: "local",
    owner_id: ids.user,
    visibility: "private",
    shared_with: [],
  };
  const sessions = [ids.session, ids.other].map((id, i) => ({
    id,
    creator_id: ids.user,
    workspace_id: ids.workspace,
    agent_id: ids.agent,
    title: i ? "转发接收会话" : "文件模块自测",
    status: "active",
    created_at: stamp,
    updated_at: stamp,
    unread_count: 0,
  }));
  const group = {
    id: ids.group,
    title: "文件协作群",
    status: "active",
    agent_ids: [ids.agent],
    captain_id: ids.agent,
    project_ids: [],
    lanes: {},
    created_at: stamp,
    updated_at: stamp,
  };
  const control = { failMessageOnce: false };
  const messages = [],
    uploads = new Map(),
    calls = [];
  const issue = {
    id: randomUUID(),
    identifier: "TEST-1",
    title: "文件协作群",
    status: "in_progress",
    workspace_id: ids.workspace,
  };
  const native = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://fixture");
      const p = url.pathname;
      const method = req.method;
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      calls.push({ p, method });
      const output = (value, status = 200) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (p === "/api/config") return output({ server_version: "v0.7.0" });
      if (p === "/api/me")
        return output({
          id: ids.user,
          name: "Files 开发自测",
          email: "fixture@example.invalid",
        });
      if (p === "/api/workspaces")
        return output([
          { id: ids.workspace, name: "隔离文件测试", slug: "files-fixture" },
        ]);
      if (p === "/api/agents")
        return output(options.withoutAgents ? [] : [agent]);
      if (p === `/api/agents/${ids.agent}`)
        return options.withoutAgents
          ? output({ error: "No Agents in this fixture" }, 404)
          : output(agent);
      if (p === "/api/runtimes")
        return output(
          control.runtimeRows ?? [runtime],
          control.runtimeStatus ?? 200,
        );
      if (p === `/api/runtimes/${ids.runtime}`) {
        res.writeHead(405, { "Content-Type": "text/plain" });
        res.end("Method Not Allowed");
        return;
      }
      if (p === "/api/projects")
        return output({ projects: [], has_more: false });
      if (p === "/api/chat/sessions") {
        if (method === "POST") {
          const data = JSON.parse(bytes);
          const s = { ...sessions[0], ...data, id: randomUUID() };
          sessions.push(s);
          return output(s, 201);
        }
        return output(options.withoutAgents ? [] : sessions);
      }
      const chat = p.match(/^\/api\/chat\/sessions\/([^/]+)(.*)$/);
      if (chat) {
        const s = sessions.find((s) => s.id === chat[1]);
        if (!s) return output({ error: "not found" }, 404);
        if (!chat[2]) return output(s);
        if (chat[2] === "/messages" && method === "POST") {
          const data = JSON.parse(bytes);
          const row = {
            id: randomUUID(),
            chat_session_id: s.id,
            role: "user",
            content: data.content,
            created_at: new Date().toISOString(),
            attachments: (data.attachment_ids || []).map((id) => {
              const f = uploads.get(id);
              return {
                id,
                filename: f.filename,
                content_type: f.content_type,
                size_bytes: f.bytes.length,
              };
            }),
          };
          messages.push(row);
          if (control.failMessageOnce) {
            control.failMessageOnce = false;
            return output({ error: "Ambiguous native delivery" }, 503);
          }
          return output({
            ...row,
            message_id: row.id,
            task_id: randomUUID(),
            attachment_ids: data.attachment_ids || [],
            queued: false,
          });
        }
        if (chat[2] === "/messages/page" || chat[2] === "/messages")
          return output({
            messages: messages.filter((m) => m.chat_session_id === s.id),
            has_more: false,
          });
        if (chat[2] === "/draft-restores") return output({ restores: [] });
        if (chat[2] === "/pending-task")
          return output({ supports_queue: true });
        if (chat[2] === "/read") return output({});
      }
      if (p === "/api/upload-file") {
        const form = await new Request("http://fixture", {
          method: "POST",
          headers: { "content-type": req.headers["content-type"] },
          body: bytes,
        }).formData();
        const file = form.get("file");
        const id = randomUUID();
        uploads.set(id, {
          filename: file.name,
          bytes: Buffer.from(await file.arrayBuffer()),
          content_type: file.type,
          session: form.get("chat_session_id"),
        });
        return output(
          {
            id,
            filename: file.name,
            content_type: file.type,
            size_bytes: file.size,
          },
          201,
        );
      }
      const attachment = p.match(/^\/api\/attachments\/([^/]+)(.*)$/);
      if (attachment) {
        const file = uploads.get(attachment[1]);
        if (!file) return output({ error: "not found" }, 404);
        if (!attachment[2])
          return output({
            id: attachment[1],
            filename: file.filename,
            content_type: file.content_type,
            size_bytes: file.bytes.length,
            chat_session_id: file.session,
          });
        res.writeHead(200, {
          "Content-Type": file.content_type,
          "Content-Length": file.bytes.length,
        });
        return res.end(file.bytes);
      }
      if (p === "/api/issues") {
        if (method === "POST") return output(issue, 201);
        return output({ issues: [issue], total: 1 });
      }
      if (p === `/api/issues/${issue.id}`) return output(issue);
      if (p.includes("/comments"))
        return output(
          method === "POST"
            ? { id: randomUUID(), ...JSON.parse(bytes), created_at: stamp }
            : [],
        );
      if (p === "/api/chat/pending-tasks") return output({ tasks: [] });
      if (p === "/api/inbox/unread-count") return output({ count: 0 });
      if (p === "/api/autopilots") return output({ autopilots: [], total: 0 });
      if (
        ["/api/squads", "/api/working-agents", "/api/inbox"].includes(p) ||
        p.endsWith("/skills") ||
        p.endsWith("/mcp-servers")
      )
        return output([]);
      return output({ error: `Unimplemented fixture route: ${p}` }, 404);
    } catch (e) {
      res.writeHead(500);
      res.end(JSON.stringify({ error: String(e) }));
    }
  });
  const sockets = new WebSocketServer({ noServer: true });
  native.on("upgrade", (req, socket, head) =>
    sockets.handleUpgrade(req, socket, head, (ws) =>
      ws.on("message", () => ws.send(JSON.stringify({ type: "auth_ack" }))),
    ),
  );
  const upstream = await listen(native);
  const store = path.join(dir, "groups.json");
  await writeFile(
    store,
    JSON.stringify({
      schema: 1,
      scopes: {
        [JSON.stringify(["files-test", ids.user, ids.workspace])]: [group],
      },
    }),
  );
  const app = createGateway({
    connectionId: "files-test",
    upstream,
    compatibleVersions: ["v0.7.0"],
    storePath: store,
    conversationPath: path.join(dir, "conversation.sqlite"),
    runtimeFileRegistry: registry,
    fileDirectorySettingsOptions: {
      localMachine: async () =>
        control.localDaemon === false
          ? null
          : control.localDaemon || {
              daemon_id: ids.daemon,
              workspaces: [{ id: ids.workspace }],
            },
      bases: [{ id: "home", label: "测试项目位置", path: dir, minDepth: 1 }],
      directLocalMachine: async () =>
        options.directBrowsing
          ? control.localDaemon === false
            ? null
            : control.localDaemon || {
                daemon_id: ids.daemon,
                workspaces: [{ id: ids.workspace }],
              }
          : null,
      computerRoot: dir,
    },
    distDir: path.resolve("dist"),
  });
  const url = await listen(app);
  const login = await fetch(url + "/app/login/pat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Agent-Chat": "1" },
    body: JSON.stringify({ token: "mul_files_fixture" }),
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const request = (
    endpoint,
    data,
    method = data ? "POST" : "GET",
    headers = {},
  ) =>
    fetch(url + endpoint, {
      method,
      headers: {
        Cookie: cookie,
        "X-Workspace-ID": ids.workspace,
        "X-Agent-Chat": "1",
        ...(data ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: data ? JSON.stringify(data) : undefined,
    });
  return {
    dir,
    root,
    url,
    config,
    registry,
    git,
    request,
    stream: (endpoint) =>
      new Promise((resolve, reject) => {
        const req = get(
          url + endpoint,
          { headers: { Cookie: cookie, "X-Workspace-ID": ids.workspace } },
          resolve,
        );
        req.once("error", reject);
      }),
    uploads,
    messages,
    calls,
    control,
    runtime,
    agent,
    scope: { chat_session_id: ids.session },
    async close() {
      app.close();
      app.closeAllConnections();
      await app.gatewayClosed;
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      native.closeAllConnections();
      await new Promise((r) => native.close(r));
      await rm(dir, { recursive: true, force: true });
    },
  };
}
