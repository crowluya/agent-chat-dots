import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createGateway } from "../server/gateway.mjs";
import { ResultMonitor, references } from "../server/result-monitor.mjs";
import { ResultFeed } from "../server/result-feed.mjs";

const user = randomUUID(),
  workspace = randomUUID(),
  chat = randomUUID(),
  agent = randomUUID(),
  task = randomUUID(),
  issue = randomUUID(),
  group = randomUUID();
const now = new Date().toISOString();
const message = {
  role: "assistant",
  task_id: task,
  chat_session_id: chat,
  created_at: now,
  content: "已创建 [QA-7](mention://issue/" + issue + ")",
  agent_id: agent,
};
const row = {
  id: issue,
  identifier: "QA-7",
  workspace_id: workspace,
  created_at: now,
  creator_id: agent,
  creator_type: "agent",
  status: "in_review",
};
async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}
async function close(server) {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await server.gatewayClosed;
}
test("accepted send survives browser sign-out and gateway restart; reader delivers with no open UI and can be revoked", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "receipt-"));
  let sends = 0,
    authorized = false;
  const native = createServer((req, res) => {
    const url = req.url.split("?")[0];
    function json(data, status = 200) {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    }
    if (url === "/api/config") return json({ server_version: "v0.8.2" });
    if (url === "/auth/verify-code")
      return json({ token: "independent-monitor-login" });
    if (url === "/api/auth/refresh")
      return json({ renewed: false, check_again_in_seconds: 120 });
    if (url === "/api/me")
      return json({ id: user, email: "qa@example.invalid" });
    if (url === "/api/workspaces") return json([{ id: workspace }]);
    if (
      url === "/api/chat/sessions/" + chat + "/messages" &&
      req.method === "POST"
    ) {
      sends++;
      return json({ task_id: task, message_id: randomUUID() });
    }
    if (url === "/api/chat/sessions/" + chat)
      return json({
        id: chat,
        creator_id: user,
        agent_id: agent,
        workspace_id: workspace,
      });
    if (url.endsWith("/messages/page")) {
      authorized =
        req.headers.authorization === "Bearer independent-monitor-login";
      return json({
        messages: [
          { ...message, task_id: randomUUID(), content: "创建工单 QA-5" },
          message,
        ],
      });
    }
    if (url.endsWith("/pending-task")) return json({});
    if (url === "/api/issues/" + issue) return json(row);
    if (url.endsWith("/comments"))
      return json([
        {
          id: "report",
          author_type: "agent",
          author_id: agent,
          created_at: now,
        },
      ]);
    return json({}, 404);
  });
  const upstream = await listen(native);
  const settings = {
    upstream,
    storePath: path.join(dir, "groups"),
    conversationPath: path.join(dir, "rooms.db"),
    sessionStorePath: path.join(dir, "sessions"),
  };
  let app = createGateway(settings),
    origin = await listen(app),
    cookie;
  t.after(async () => {
    await close(app);
    await close(native);
    await rm(dir, { recursive: true, force: true });
  });
  const call = async (route, data, method = data ? "POST" : "GET") => {
    const rsp = await fetch(origin + route, {
      method,
      headers: {
        "X-Agent-Chat": "1",
        "X-Workspace-ID": workspace,
        "content-type": "application/json",
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    if (route === "/app/login/pat")
      cookie = rsp.headers.get("set-cookie").split(";")[0];
    assert.equal(rsp.status, 200, route);
    return rsp.json();
  };
  await call("/app/login/pat", { token: "mul_fixture" });
  await call("/app/results/monitor", { code: "123456" });
  await call("/api/chat/sessions/" + chat + "/messages", { content: "test" });
  await call("/app/session", null, "DELETE");
  cookie = null;
  await close(app);
  assert.ok(
    !(await readFile(settings.sessionStorePath + ".results", "utf8")).includes(
      "independent-monitor-login",
    ),
  );
  app = createGateway(settings);
  origin = await listen(app);
  const db = new DatabaseSync(settings.conversationPath, { readOnly: true });
  try {
    for (
      let i = 0;
      i < 60 && !db.prepare("SELECT 1 FROM result_events").get();
      i++
    )
      await delay(50);
    const events = db.prepare("SELECT * FROM result_events").all();
    assert.equal(events.length, 1);
    assert.equal(events[0].room, "direct/" + chat);
    assert.equal(events[0].seen, 0);
    assert.equal(JSON.parse(events[0].data).comment, "report");
    assert.equal(authorized, true);
    assert.equal(sends, 1);
  } finally {
    db.close();
  }
  await call("/app/login/pat", { token: "mul_fixture" });
  assert.equal((await call("/app/results")).continuous, true);
  assert.equal(
    (await call("/app/results/monitor", null, "DELETE")).continuous,
    false,
  );
});
function monitorDatabase() {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE entries(seq INTEGER PRIMARY KEY,room TEXT,data TEXT);CREATE TABLE rooms(k TEXT,group_id TEXT,actor TEXT,workspace TEXT);CREATE TABLE turns(room TEXT,data TEXT)",
  );
  return db;
}

for (const phase of ["direct reply", "Orca issue lookup"]) {
  test(`shutdown during ${phase} preserves the source for exactly one receipt after restart`, async (t) => {
    const db = monitorDatabase();
    const scope = JSON.stringify(["one", user, workspace]);
    const direct = phase === "direct reply";
    const room = direct ? "direct/" + chat : "orca/bot/" + "a".repeat(32);
    const session = "/api/chat/sessions/" + chat;
    const reached = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const auth = {
      valid: () => true,
      workspace,
      user,
      read: async (path) => {
        if (path === session)
          return {
            id: chat,
            creator_id: user,
            workspace_id: workspace,
            agent_id: agent,
          };
        if (path.startsWith(session + "/messages/page")) {
          reached.resolve();
          await resume.promise;
          return { messages: [message] };
        }
        if (path === session + "/pending-task") return {};
        if (path === "/api/issues/" + issue) {
          if (!direct) {
            reached.resolve();
            await resume.promise;
          }
          return row;
        }
        if (path.startsWith("/api/issues/" + issue + "/comments")) return [];
        throw Error(path);
      },
      orca: async () => ({
        messages: [{ ...message, createdAt: new Date().toISOString() }],
      }),
    };
    const start = () =>
      new ResultMonitor(new ResultFeed(db), "one", async () => auth, {
        interval: 0,
      });
    let monitor = start();
    t.after(async () => {
      resume.resolve();
      await monitor.close();
      db.close();
    });
    monitor.track(scope, room, task);
    const polling = monitor.run(scope);
    await Promise.race([
      reached.promise,
      polling.then(() => {
        throw Error("missed shutdown point");
      }),
    ]);
    // Match the gateway teardown order while the upstream read is in flight.
    monitor.feed.close();
    const closing = monitor.close();
    resume.resolve();
    await closing;
    assert.equal(
      db.prepare("SELECT task FROM result_sources").get()?.task,
      task,
    );
    assert.equal(db.prepare("SELECT 1 FROM result_watches").get(), undefined);

    monitor = start();
    await monitor.run(scope);
    await monitor.run(scope);
    assert.equal(db.prepare("SELECT 1 FROM result_sources").get(), undefined);
    const events = db.prepare("SELECT room, issue FROM result_events").all();
    assert.equal(events.length, 1);
    assert.equal(events[0].room, room);
    assert.equal(events[0].issue, issue);
  });
}

test("monitor ignores group history, pending turns and old sources while keeping direct Orca delivery", async (t) => {
  const db = monitorDatabase();
  const feed = new ResultFeed(db);
  const scope = JSON.stringify(["one", user, workspace]);
  const orca = "orca/bot/" + "a".repeat(32);
  const orcaGroup = "orca/group/" + "b".repeat(32);
  const calls = [];
  const auth = {
    valid: () => true,
    workspace,
    user,
    read: async (path) => {
      calls.push(path);
      if (path.includes("/comments")) return [];
      if (path.endsWith(issue)) return row;
      throw Error(path);
    },
    orca: async (room) => {
      calls.push(room);
      return { messages: [{ ...message, createdAt: new Date(Date.now() + 500).toISOString() }] };
    },
  };
  const monitor = new ResultMonitor(feed, "one", async () => auth, { interval: 0 });
  t.after(async () => {
    await monitor.close();
    feed.close();
    db.close();
  });
  const key = JSON.stringify(["one", user, workspace, "group", group]);
  db.prepare("INSERT INTO rooms VALUES(?,?,?,?)").run(key, group, user, workspace);
  db.prepare("INSERT INTO entries(room,data) VALUES(?,?)").run(key, JSON.stringify(message));
  db.prepare("INSERT INTO turns VALUES(?,?)").run(key, JSON.stringify({
    state: "running", session_id: chat, agent_id: agent, task_id: task,
  }));
  monitor.track(scope, orcaGroup, "orca");
  monitor.track(scope, "group/" + group, task);
  assert.equal(db.prepare("SELECT 1 FROM result_sources").get(), undefined);
  db.prepare("INSERT INTO result_sources VALUES(?,?,?,?)").run(scope, orcaGroup, "orca", Date.now());
  monitor.tick();
  assert.equal(monitor.flights.size, 0);
  await monitor.run(scope);
  assert.deepEqual(calls, []);
  monitor.track(scope, orca, "orca");
  monitor.tick();
  await monitor.run(scope);
  await monitor.run(scope);
  assert.ok(!calls.includes(orcaGroup));
  const events = db.prepare("SELECT room FROM result_events").all();
  assert.deepEqual(events.map((x) => x.room), [orca]);
  assert.deepEqual(references("创建工单 `QA-5`"), []);
});
