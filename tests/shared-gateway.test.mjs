import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createGateway } from "../server/gateway.mjs";
const W = "11111111-1111-4111-8111-111111111111",
  A = "22222222-2222-4222-8222-222222222222",
  B = "33333333-3333-4333-8333-333333333333";
const listen = (s) =>
  new Promise((resolve) =>
    s.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${s.address().port}`),
    ),
  );
const stop = (s) =>
  new Promise((resolve) => {
    s.close(resolve);
    s.closeAllConnections();
  });
const until = async (fn) => {
  for (let n = 0; n < 200; n++) {
    const result = await fn();
    if (result) return result;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw Error("Business state did not converge");
};

test("two device listeners share groups, optimistic edits, memory, dispatch deduplication and scoped events", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "acs-shared-"));
  const issues = [],
    comments = [],
    sessions = [];
  let sends = 0;
  const heldAgents = new Set([A]);
  const invalidTokens = new Set();
  const deniedTokens = new Set();
  const upstream = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture"),
      p = url.pathname;
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const data = raw ? JSON.parse(raw) : {};
    const send = (value, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (p === "/api/config") return send({ server_version: "v0.4.29" });
    if (invalidTokens.has(req.headers.authorization))
      return send({ error: "token expired" }, 401);
    if (p === "/api/me")
      return send({
        id:
          req.headers.authorization === "Bearer mul_other" ? "other" : "owner",
      });
    if (p === "/api/workspaces")
      return send(
        deniedTokens.has(req.headers.authorization)
          ? []
          : [
              { id: W, slug: "test" },
              { id: A, slug: "other-workspace" },
            ],
      );
    if (p === "/api/agents")
      return send([
        { id: A, name: "Agent A" },
        { id: B, name: "Agent B" },
      ]);
    if (p === "/api/projects") return send({ projects: [] });
    if (p === "/api/issues") {
      if (req.method === "POST") {
        const issue = {
          ...data,
          id: randomUUID(),
          identifier: "QA-" + (issues.length + 1),
          assignee_id: null,
        };
        issues.push(issue);
        return send(issue, 201);
      }
      return send({ issues, has_more: false });
    }
    const issue = issues.find((i) => p.startsWith(`/api/issues/${i.id}`));
    if (issue) {
      if (p.endsWith("/comments")) {
        if (req.method === "POST") {
          const c = {
            ...data,
            auth: req.headers.authorization,
            id: randomUUID(),
            created_at: new Date().toISOString(),
          };
          comments.push({ ...c, issue_id: issue.id });
          return send(c, 201);
        }
        return send(comments.filter((c) => c.issue_id === issue.id));
      }
      return send(issue);
    }
    if (p === "/api/chat/sessions") {
      if (req.method === "POST") {
        const s = { ...data, id: randomUUID() };
        sessions.push(s);
        return send(s, 201);
      }
      return send(sessions);
    }
    const session = sessions.find((s) =>
      p.startsWith(`/api/chat/sessions/${s.id}`),
    );
    if (session) {
      if (p.endsWith("/messages") && req.method === "POST") {
        sends++;
        session.task = randomUUID();
        session.content = data.content;
        return send({
          task_id: session.task,
          message_id: randomUUID(),
          attachment_ids: [],
        });
      }
      if (p.endsWith("/messages/page"))
        return send({
          messages:
            session.task && !heldAgents.has(session.agent_id)
              ? [
                  {
                    id: session.task,
                    role: "assistant",
                    task_id: session.task,
                    content: "fixture reply",
                    created_at: new Date().toISOString(),
                  },
                ]
              : [],
          has_more: false,
        });
      if (p.endsWith("/pending-task"))
        return send(
          heldAgents.has(session.agent_id)
            ? { task_id: session.task, status: "running", supports_queue: true }
            : { supports_queue: true },
        );
      return send(session);
    }
    if (p.startsWith("/api/tasks/"))
      return send([{ seq: 1, type: "text", content: "fixture reply" }]);
    return send({ error: "fixture route missing" }, 404);
  });
  const gateway = createGateway({
    upstream: await listen(upstream),
    storePath: path.join(dir, "groups.json"),
    conversationPath: path.join(dir, "group-conversations.sqlite"),
  });
  const peer = gateway.createListener(),
    bases = [await listen(gateway), await listen(peer)];
  const original = globalThis.WebSocket;
  class FixtureSocket extends EventTarget {
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event("open")));
    }
    send() {
      this.dispatchEvent(
        new MessageEvent("message", { data: '{"type":"auth_ack"}' }),
      );
    }
    close() {}
  }
  globalThis.WebSocket = FixtureSocket;
  t.after(async () => {
    globalThis.WebSocket = original;
    await stop(gateway);
    await stop(peer);
    await gateway.gatewayClosed;
    await stop(upstream);
    await rm(dir, { recursive: true, force: true });
  });
  const login = async (base, token) => {
    const r = await fetch(base + "/app/login/pat", {
      method: "POST",
      headers: { "X-Agent-Chat": "1" },
      body: JSON.stringify({ token }),
    });
    assert.equal(r.status, 200);
    return r.headers.get("set-cookie").split(";")[0];
  };
  const cookies = [
      await login(bases[0], "mul_desktop"),
      await login(bases[1], "mul_phone"),
    ],
    other = await login(bases[1], "mul_other");
  const call = async (
    device,
    p,
    method = "GET",
    data,
    cookie = cookies[device],
  ) => {
    const r = await fetch(bases[device] + p, {
      method,
      headers: { Cookie: cookie, "X-Agent-Chat": "1", "X-Workspace-ID": W },
      body: data && JSON.stringify(data),
    });
    return { status: r.status, data: await r.json() };
  };
  assert.equal(
    (await call(1, "/app/session", "GET", undefined, cookies[0])).status,
    200,
  );
  const streams = [];
  for (const [cookie, workspace] of [
    [cookies[1], W],
    [other, W],
    [cookies[1], A],
  ]) {
    const controller = new AbortController();
    const response = await fetch(
      bases[1] + `/app/events?workspace_id=${workspace}`,
      {
        headers: { Cookie: cookie },
        signal: controller.signal,
      },
    );
    let text = "";
    const reading = (async () => {
      try {
        for await (const chunk of response.body)
          text += Buffer.from(chunk).toString();
      } catch {}
    })();
    streams.push({ controller, reading, text: () => text });
  }
  t.after(async () => {
    for (const s of streams) s.controller.abort();
    await Promise.all(streams.map((s) => s.reading));
  });
  const created = await call(0, "/app/groups", "POST", {
    title: "Shared",
    agent_ids: [A, B],
    captain_id: A,
    project_ids: [],
  });
  assert.equal(created.status, 201);
  const group = created.data,
    base = `/app/groups/${group.id}`;
  assert.equal((await call(1, "/app/groups")).data[0].id, group.id);
  assert.deepEqual(
    (await call(1, "/app/groups", "GET", undefined, other)).data,
    [],
  );
  assert.equal((await call(1, base, "GET", undefined, other)).status, 404);
  assert.equal(
    (
      await fetch(bases[1] + "/app/groups", {
        headers: { Cookie: cookies[1], "X-Workspace-ID": A },
      })
    ).status,
    200,
  );
  const otherWorkspace = await fetch(bases[1] + "/app/groups", {
    headers: { Cookie: cookies[1], "X-Workspace-ID": A },
  });
  assert.deepEqual(await otherWorkspace.json(), []);
  await until(() => streams[0].text().includes("chat:group_updated"));
  assert(!streams[1].text().includes("chat:group_updated"));
  assert(!streams[2].text().includes("chat:group_updated"));
  const edits = await Promise.all(
    [0, 1].map((device) =>
      call(device, base, "PATCH", {
        title: "Edited " + device,
        expected_revision: group.revision,
      }),
    ),
  );
  assert.deepEqual(edits.map((r) => r.status).sort(), [200, 409]);
  assert.equal(
    (await call(0, base)).data.title,
    (await call(1, base)).data.title,
  );
  await until(
    async () => (await call(1, base + "/conversation")).data.issue_id,
  );
  const message = {
    client_id: randomUUID(),
    agent_id: A,
    content: "from desktop",
    attachment_ids: [],
  };
  const both = await Promise.all(
    [0, 1].map((device) => call(device, base + "/messages", "POST", message)),
  );
  assert(
    both.every((r) => [200, 202].includes(r.status)),
    JSON.stringify(both),
  );
  assert.equal(both[0].data.turn_id, both[1].data.turn_id);
  await until(() => sends === 1);
  assert.equal(sends, 1);
  await call(1, base + "/messages", "POST", {
    ...message,
    agent_id: B,
    client_id: randomUUID(),
    content: "from phone",
  });
  await until(async () =>
    (await call(0, base + "/conversation")).data.messages.some(
      (m) => m.agent_id === B && m.content === "fixture reply",
    ),
  );
  const concurrent = (await call(0, base + "/conversation")).data.turns;
  assert.equal(
    concurrent.find((t) => t.agent_id === A).state,
    "running",
    "desktop Agent still active while phone Agent finishes",
  );
  assert.equal(concurrent.find((t) => t.agent_id === B).state, "completed");
  assert.equal(sends, 2);
  heldAgents.delete(A);
  await until(async () =>
    (await call(1, base + "/conversation")).data.messages.some(
      (m) => m.agent_id === A && m.content === "fixture reply",
    ),
  );
  const memory = await call(1, base + "/memory", "PUT", {
    content: "shared memory",
    expected_revision: 0,
  });
  assert.equal(memory.status, 200);
  assert.equal(
    (await call(0, base + "/conversation")).data.memory.pinned,
    "shared memory",
  );
  // A new login has not opened the workspace yet. The background worker
  // should verify its access after the device that started the job signs out.
  await login(bases[0], "mul_returning");
  await login(bases[0], "mul_denied");
  deniedTokens.add("Bearer mul_denied");
  const stale = await login(bases[0], "mul_stale");
  assert.equal(
    (await call(0, "/app/groups", "GET", undefined, stale)).status,
    200,
  );
  invalidTokens.add("Bearer mul_stale");
  heldAgents.add(A);
  await call(1, base + "/messages", "POST", {
    ...message,
    client_id: randomUUID(),
    content: "phone job survives phone logout",
  });
  await until(() => sends === 3);
  const beforeLogout = comments.length;
  deniedTokens.add("Bearer mul_desktop");
  assert.equal((await call(1, "/app/session", "DELETE")).status, 200);
  heldAgents.delete(A);
  await until(() => comments.length > beforeLogout);
  assert.equal(comments.at(-1).auth, "Bearer mul_returning");
  assert.equal(sends, 3);
  deniedTokens.delete("Bearer mul_desktop");
  for (const s of streams) s.controller.abort();
  await Promise.all(streams.map((s) => s.reading));
  await stop(gateway);
  assert.equal(
    (await call(1, base, "GET", undefined, cookies[0])).status,
    200,
    "closing one entry keeps shared session and engine alive",
  );
  assert(
    (await readFile(path.join(dir, "groups.json"), "utf8")).includes(group.id),
  );
});

test("index closes the other listener when one configured port cannot bind", async (t) => {
  const blocker = createServer(),
    free = createServer();
  await listen(blocker);
  await listen(free);
  const port = free.address().port;
  await stop(free);
  const dir = await mkdtemp(path.join(tmpdir(), "acs-bind-"));
  t.after(async () => {
    await stop(blocker);
    await rm(dir, { recursive: true, force: true });
  });
  const child = spawn(
    process.execPath,
    ["server/index.mjs", "--ports", `${port},${blocker.address().port}`],
    {
      env: {
        ...process.env,
        APP_HOST: "127.0.0.1",
        APP_SECONDARY_HOST: "127.0.0.1",
        APP_GROUP_STORE: path.join(dir, "groups.json"),
        APP_CONVERSATION_STORE: path.join(dir, "db.sqlite"),
      },
      stdio: "pipe",
    },
  );
  let output = "";
  child.stderr.on("data", (b) => (output += b));
  child.stdout.resume();
  const exit = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(Error("Service hung on bind failure"));
    }, 5000);
    child.on("exit", (code) => {
      clearTimeout(timeout);
      resolve(code);
    });
  });
  assert.notEqual(exit, 0);
  assert.match(output, /EADDRINUSE/);
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(port, "127.0.0.1", resolve);
  });
  await stop(probe);
});
