import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createGateway } from "../server/gateway.mjs";
import { GroupStore } from "../server/groups.mjs";

const W = "11111111-1111-4111-8111-111111111111";
const A = "22222222-2222-4222-8222-222222222222";
const listen = async (server) => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
};
const stop = async (server) => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await server.gatewayClosed;
};
const output = (res, status, data) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
};

test("readiness reports a missing production build independently of liveness", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "acs-no-build-"));
  const gateway = createGateway({
    distDir: path.join(dir, "dist"),
    storePath: path.join(dir, "groups.json"),
  });
  const base = await listen(gateway);
  t.after(async () => {
    await stop(gateway);
    await rm(dir, { recursive: true, force: true });
  });
  const health = await fetch(base + "/healthz");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });
  const ready = await fetch(base + "/readyz");
  assert.equal(ready.status, 503);
  assert.deepEqual(await ready.json(), { status: "build_missing" });
  assert.equal((await fetch(base + "/readyz", { method: "HEAD" })).status, 503);
});

test("chat lists hide native group execution sessions created by another gateway", async (t) => {
  const groupTitle = `群执行 · ${W} · ${A}`;
  const direct = { id: "direct", title: "销售群执行 · 讨论", status: "active" };
  const similar = { id: "similar", title: `群执行 · ${W}`, status: "archived" };
  const upstream = createServer((req, res) => {
    if (req.url === "/api/me") return output(res, 200, { id: "user" });
    if (req.url === "/api/chat/sessions?status=all")
      return output(res, 200, [
        direct,
        { id: "foreign-active", title: groupTitle, status: "active" },
        similar,
        { id: "foreign-archived", title: groupTitle, status: "archived" },
      ]);
    return output(res, 404, { error: "not found" });
  });
  const gateway = createGateway({ upstream: await listen(upstream) });
  const base = await listen(gateway);
  t.after(async () => {
    await stop(gateway);
    await stop(upstream);
  });
  const login = await fetch(base + "/app/login/pat", {
    method: "POST",
    headers: { "X-Agent-Chat": "1", "Content-Type": "application/json" },
    body: JSON.stringify({ token: "mul_test" }),
  });
  assert.equal(login.status, 200);
  const response = await fetch(base + "/api/chat/sessions?status=all", {
    headers: {
      Cookie: login.headers.get("set-cookie").split(";")[0],
      "X-Workspace-ID": W,
    },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [direct, similar]);
});

test("gateway isolates login sessions, strips credentials, checks origin and forbids runtime/env administration", async (t) => {
  const calls = [];
  const upstream = createServer(async (req, res) => {
    calls.push({
      url: req.url,
      method: req.method,
      auth: req.headers.authorization,
      workspace: req.headers["x-workspace-id"],
    });
    if (req.url === "/api/config")
      return output(res, 200, { server_version: "v0.4.29" });
    if (req.url === "/api/me")
      return output(res, 200, {
        id: req.headers.authorization === "Bearer mul_user_one" ? "one" : "two",
        name: "User",
      });
    if (req.url === "/api/workspaces")
      return output(res, 200, [{ id: W, slug: "test", name: "test" }]);
    if (req.url === "/api/chat/sessions")
      return output(res, 200, [
        { id: "session", creator: req.headers.authorization },
      ]);
    output(res, 404, { error: "not found" });
  });
  const upstreamURL = await listen(upstream),
    dir = await mkdtemp(path.join(tmpdir(), "acs-gateway-"));
  const gateway = createGateway({
    upstream: upstreamURL,
    storePath: path.join(dir, "groups.json"),
  });
  const base = await listen(gateway);
  t.after(async () => {
    await stop(gateway);
    await stop(upstream);
    await rm(dir, { recursive: true, force: true });
  });
  const request = (endpoint, init = {}) => fetch(base + endpoint, init);
  const post = (token, headers = {}) =>
    request("/app/login/pat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Agent-Chat": "1",
        ...headers,
      },
      body: JSON.stringify({ token }),
    });
  assert.equal((await request("/api/chat/sessions")).status, 401);
  assert.equal(
    (await request("/app/login/pat", { method: "POST", body: "{}" })).status,
    403,
  );
  assert.equal((await post("mat_task")).status, 400);
  assert.equal(
    (await post("mul_user_one", { Origin: "https://attacker.example" })).status,
    403,
  );
  const login = await post("mul_user_one");
  assert.equal(login.status, 200);
  const loginData = await login.json();
  assert.deepEqual(loginData.user, { id: "one", name: "User" });
  assert.equal(loginData.identity.principalId, "one");
  assert.match(loginData.identity.generation, /^[a-f0-9]{32}$/);
  assert(!JSON.stringify(loginData).includes("mul_"));
  const setCookie = login.headers.get("set-cookie");
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert(!setCookie.includes("mul_"));
  const cookie = setCookie.split(";")[0];
  const authHeaders = {
    Cookie: cookie,
    "X-Workspace-ID": W,
    "X-Agent-Chat": "1",
  };
  const result = await request("/api/chat/sessions", {
    headers: { ...authHeaders, Authorization: "Bearer attacker_override" },
  });
  assert.equal(result.status, 200);
  assert.equal(calls.at(-1).auth, "Bearer mul_user_one");
  assert.equal(calls.at(-1).workspace, W);
  assert.equal(
    (await request("/api/agents/" + A + "/env", { headers: authHeaders }))
      .status,
    404,
  );
  assert.equal(
    (
      await request("/api/runtimes/" + A, {
        method: "DELETE",
        headers: authHeaders,
      })
    ).status,
    404,
  );
  assert.equal(
    (await request("/api/cloud-billing/balance", { headers: authHeaders }))
      .status,
    404,
  );
  const login2 = await post("mul_user_two");
  const cookie2 = login2.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (
      await (
        await request("/app/session", { headers: { Cookie: cookie2 } })
      ).json()
    ).user.id,
    "two",
  );
  await request("/app/session", { method: "DELETE", headers: authHeaders });
  assert.equal(
    (await request("/app/session", { headers: { Cookie: cookie } })).status,
    401,
  );
  assert.equal(
    (await request("/app/session", { headers: { Cookie: cookie2 } })).status,
    200,
  );
});

test("gateway preserves upload bytes and workspace scope, and never retries an ambiguous mutation", async (t) => {
  let seenBody = "",
    count = 0,
    seenWorkspace = "";
  const fixture = Buffer.from([0, 1, 2, 255, 128, 42]);
  const upstream = createServer(async (req, res) => {
    if (req.url === "/api/config")
      return output(res, 200, { server_version: "v0.4.29" });
    if (req.url === "/api/me")
      return output(res, 200, { id: "one", name: "User" });
    if (req.url === "/api/upload-file") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      seenBody = Buffer.concat(chunks).toString();
      seenWorkspace = req.headers["x-workspace-id"];
      return output(res, 200, { id: A });
    }
    if (req.url === `/api/attachments/${A}/download`) {
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": 'attachment; filename="binary.dat"',
      });
      return res.end(fixture);
    }
    if (req.url === `/api/chat/sessions/${A}/messages`) {
      count++;
      return output(res, 500, { error: "after commit failure" });
    }
    return output(res, 404, {});
  });
  const gateway = createGateway({ upstream: await listen(upstream) }),
    base = await listen(gateway);
  t.after(async () => {
    await stop(gateway);
    await stop(upstream);
  });
  const login = await fetch(base + "/app/login/pat", {
    method: "POST",
    headers: { "X-Agent-Chat": "1", "Content-Type": "application/json" },
    body: JSON.stringify({ token: "mul_test" }),
  });
  const headers = {
    Cookie: login.headers.get("set-cookie").split(";")[0],
    "X-Workspace-ID": W,
    "X-Agent-Chat": "1",
  };
  const form = new FormData();
  form.append("file", new Blob(["real multipart bytes"]), "fixture.txt");
  form.append("chat_session_id", A);
  const upload = await fetch(base + "/api/upload-file", {
    method: "POST",
    headers,
    body: form,
  });
  assert.equal(upload.status, 200);
  assert.match(seenBody, /real multipart bytes/);
  assert.match(seenBody, new RegExp(A));
  assert.equal(seenWorkspace, W);
  const binary = await fetch(base + `/api/attachments/${A}/download`, {
    headers,
  });
  assert.deepEqual(Buffer.from(await binary.arrayBuffer()), fixture);
  assert.match(binary.headers.get("content-disposition"), /binary.dat/);
  assert.equal(
    (
      await fetch(base + `/api/chat/sessions/${A}/messages`, {
        method: "POST",
        headers,
        body: JSON.stringify({ content: "once" }),
      })
    ).status,
    500,
  );
  assert.equal(count, 1);
});

test("group store serializes edits, isolates users/workspaces, and reconciles a lost native session create response", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "acs-group-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new GroupStore(path.join(dir, "groups.json"));
  const sessions = [];
  let creates = 0,
    loseFirst = true;
  const upstream = async (endpoint, init) => {
    if (endpoint === "/api/agents") return [{ id: A, archived_at: null }];
    if (endpoint === "/api/projects") return { projects: [] };
    if (endpoint === "/api/chat/sessions?status=all") return sessions;
    if (endpoint === "/api/chat/sessions") {
      creates++;
      const fields = JSON.parse(init.body);
      const session = { ...fields, id: "native-session" };
      sessions.push(session);
      if (loseFirst) {
        loseFirst = false;
        throw Error("response lost after commit");
      }
      return session;
    }
    throw Error(endpoint);
  };
  const call = (method, endpoint, data = {}, user = "alice", workspace = W) =>
    store.handle({ method, endpoint, data, user, workspace, upstream });
  const [first, second] = await Promise.all([
    call("POST", "/app/groups", {
      title: "First",
      agent_ids: [A],
      captain_id: A,
      project_ids: [],
    }),
    call("POST", "/app/groups", {
      title: "Second",
      agent_ids: [A],
      captain_id: A,
      project_ids: [],
    }),
  ]);
  assert.equal((await call("GET", "/app/groups")).data.length, 2);
  assert.equal((await call("GET", "/app/groups", {}, "bob")).data.length, 0);
  assert.equal(
    (await call("GET", "/app/groups", {}, "alice", "another-workspace")).data
      .length,
    0,
  );
  await assert.rejects(
    call("GET", "/app/groups/" + first.data.id, {}, "bob"),
    (e) => e.status === 404,
  );
  const lane = "/app/groups/" + first.data.id + "/lane";
  await assert.rejects(call("POST", lane, { agent_id: A }), /response lost/);
  const recovered = await call("POST", lane, { agent_id: A });
  assert.equal(recovered.data.session_id, "native-session");
  assert.equal(creates, 1);
  await assert.rejects(
    call("PATCH", "/app/groups/" + second.data.id, {
      captain_id: "not-a-member",
    }),
    (e) => e.status === 400,
  );
  const disk = JSON.parse(
    await readFile(path.join(dir, "groups.json"), "utf8"),
  );
  assert.equal(disk.scopes[store.scopeKey("alice", W)].length, 2);
});

test("version drift does not veto an explicit chat send or duplicate its native request", async (t) => {
  let writes = 0;
  const upstream = createServer((req, res) => {
    if (req.url === "/api/me")
      return output(res, 200, { id: "one", name: "User" });
    if (req.url === "/api/config")
      return output(res, 200, { server_version: "v0.8.2" });
    writes++;
    output(res, 201, { task_id: "accepted-once" });
  });
  const gateway = createGateway({ upstream: await listen(upstream) }),
    base = await listen(gateway);
  t.after(async () => {
    await stop(gateway);
    await stop(upstream);
  });
  const login = await fetch(base + "/app/login/pat", {
    method: "POST",
    headers: { "X-Agent-Chat": "1", "Content-Type": "application/json" },
    body: JSON.stringify({ token: "mul_test" }),
  });
  const response = await fetch(base + `/api/chat/sessions/${A}/messages`, {
    method: "POST",
    headers: {
      Cookie: login.headers.get("set-cookie").split(";")[0],
      "X-Workspace-ID": W,
      "X-Agent-Chat": "1",
    },
    body: JSON.stringify({ content: "explicit send" }),
  });
  assert.equal(response.status, 201);
  assert.equal(writes, 1);
  assert.equal((await response.json()).task_id, "accepted-once");
});

test("project view watermarks stay scoped and cannot move backwards or lose precision", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "acs-views-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new GroupStore(path.join(dir, "groups.json"));
  const call = (method, data = {}, user = "alice") =>
    store.handle({
      endpoint: "/app/project-views",
      method,
      data,
      user,
      workspace: W,
      upstream: async () => ({ id: A }),
    });
  await call("PUT", {
    project_id: A,
    activity_at: "2026-10-19T00:00:00.123457Z",
  });
  await call("PUT", {
    project_id: A,
    activity_at: "2026-10-19T00:00:00.123456Z",
  });
  assert.equal((await call("GET")).data[A], "2026-10-19T00:00:00.123457Z");
  assert.deepEqual((await call("GET", {}, "bob")).data, {});
});

test("cached group clients cannot bypass Issue recording through the old lane endpoint", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "acs-lane-upgrade-"));
  let nativeSends = 0;
  const upstream = createServer(async (req, res) => {
    if (req.url === "/api/config")
      return output(res, 200, { server_version: "v0.4.29" });
    if (req.url === "/api/me")
      return output(res, 200, { id: "one", name: "Tester" });
    if (req.url === "/api/workspaces") return output(res, 200, [{ id: W }]);
    if (req.url === "/api/agents") return output(res, 200, [{ id: A }]);
    if (req.url === "/api/projects") return output(res, 200, { projects: [] });
    if (req.url === "/api/issues")
      return output(res, 201, { id: A, identifier: "QA-1" });
    if (req.url === "/api/issues/" + A)
      return output(res, 200, { id: A, assignee_id: null });
    if (req.url.startsWith("/api/chat/")) nativeSends++;
    return output(res, 404, {});
  });
  const gateway = createGateway({
      upstream: await listen(upstream),
      storePath: path.join(dir, "groups.json"),
    }),
    base = await listen(gateway);
  t.after(async () => {
    await stop(gateway);
    await stop(upstream);
    await rm(dir, { recursive: true, force: true });
  });
  const login = await fetch(base + "/app/login/pat", {
    method: "POST",
    headers: { "X-Agent-Chat": "1", "Content-Type": "application/json" },
    body: JSON.stringify({ token: "mul_test" }),
  });
  const headers = {
    Cookie: login.headers.get("set-cookie").split(";")[0],
    "X-Agent-Chat": "1",
    "X-Workspace-ID": W,
    "Content-Type": "application/json",
  };
  const result = await fetch(base + "/app/groups", {
    method: "POST",
    headers,
    body: JSON.stringify({
      title: "Team",
      agent_ids: [A],
      captain_id: A,
      project_ids: [],
    }),
  });
  assert.equal(result.status, 201);
  const group = await result.json();
  const legacy = await fetch(base + "/app/groups/" + group.id + "/lane", {
    method: "POST",
    headers,
    body: JSON.stringify({ agent_id: A }),
  });
  assert.equal(legacy.status, 409);
  assert.equal(nativeSends, 0);
});

test("native relative avatars are resolved from the authorized agent and never proxy caller URLs or executable SVG", async (t) => {
  let raw = "/api/avatars/signed/workspaces/avatar.png";
  let requested = [];
  const upstream = createServer((req, res) => {
    requested.push(req.url);
    if (req.url === "/api/config")
      return output(res, 200, { server_version: "v0.4.29" });
    if (req.url === "/api/me")
      return output(res, 200, { id: "one", name: "one" });
    if (req.url === "/api/workspaces") return output(res, 200, [{ id: W }]);
    if (req.url === `/api/agents/${A}`)
      return output(res, 200, { id: A, avatar_url: raw });
    if (req.url === raw) {
      res.writeHead(200, {
        "Content-Type": raw.endsWith("svg") ? "image/svg+xml" : "image/png",
      });
      return res.end("avatar");
    }
    output(res, 404, {});
  });
  const dir = await mkdtemp(path.join(tmpdir(), "acs-avatars-"));
  const upstreamURL = await listen(upstream);
  const gateway = createGateway({
    upstream: upstreamURL,
    storePath: path.join(dir, "groups.json"),
  });
  const base = await listen(gateway);
  t.after(async () => {
    await stop(gateway);
    await stop(upstream);
    await rm(dir, { recursive: true, force: true });
  });
  const endpoint = `/app/agent-avatar/${A}?workspace_id=${W}`;
  assert.equal((await fetch(base + endpoint)).status, 401);
  const login = await fetch(base + "/app/login/pat", {
    method: "POST",
    headers: { "X-Agent-Chat": "1", "Content-Type": "application/json" },
    body: JSON.stringify({ token: "mul_test" }),
  });
  const headers = { cookie: login.headers.get("set-cookie").split(";")[0] };
  const image = await fetch(
    base + endpoint + "&url=http://attacker.invalid/secret",
    { headers },
  );
  assert.equal(image.status, 200);
  assert.equal(await image.text(), "avatar");
  assert(!requested.some((p) => p.includes("attacker")));
  const before = requested.length;
  assert.equal(
    (
      await fetch(base + `/app/agent-avatar/${A}?workspace_id=${A}`, {
        headers,
      })
    ).status,
    403,
  );
  assert(!requested.slice(before).some((p) => p.includes("/avatars/")));
  raw = "/api/attachments/private/download";
  assert.equal((await fetch(base + endpoint, { headers })).status, 400);
  raw = "/uploads/avatar.svg";
  assert.equal((await fetch(base + endpoint, { headers })).status, 415);
});

test("relative avatar proxy is session-bound, image-only and cannot escape the public upload namespace", async (t) => {
  const calls = [];
  const upstream = createServer((req, res) => {
    calls.push({ url: req.url, auth: req.headers.authorization });
    if (req.url === "/api/config")
      return output(res, 200, { server_version: "v0.4.29" });
    if (req.url === "/api/me")
      return output(res, 200, { id: "one", name: "User" });
    if (req.url === "/uploads/avatars/test.svg") {
      res.writeHead(200, { "Content-Type": "image/svg+xml" });
      return res.end('<svg xmlns="http://www.w3.org/2000/svg"/>');
    }
    if (req.url === "/uploads/document.html") {
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end("evil");
    }
    output(res, 404, {});
  });
  const upstreamURL = await listen(upstream),
    dir = await mkdtemp(path.join(tmpdir(), "acs-avatar-"));
  const gateway = createGateway({
      upstream: upstreamURL,
      storePath: path.join(dir, "groups.json"),
    }),
    base = await listen(gateway);
  t.after(async () => {
    await stop(gateway);
    await stop(upstream);
    await rm(dir, { recursive: true, force: true });
  });
  const asset =
    "/app/avatar?path=" + encodeURIComponent("/uploads/avatars/test.svg");
  assert.equal((await fetch(base + asset)).status, 401);
  const login = await fetch(base + "/app/login/pat", {
    method: "POST",
    headers: { "X-Agent-Chat": "1", "Content-Type": "application/json" },
    body: JSON.stringify({ token: "mul_test" }),
  });
  const headers = { Cookie: login.headers.get("set-cookie").split(";")[0] };
  const img = await fetch(base + asset, { headers });
  assert.equal(img.status, 200);
  assert.match(await img.text(), /<svg/);
  assert.equal(calls.at(-1).auth, undefined);
  for (const path of [
    "https://evil.example/a.png",
    "/uploads/../api/me",
    "//evil.example/a.png",
    "/api/me",
    "/uploads/%2e%2e/api/me",
  ])
    assert.equal(
      (
        await fetch(base + "/app/avatar?path=" + encodeURIComponent(path), {
          headers,
        })
      ).status,
      400,
    );
  assert.equal(
    (
      await fetch(
        base +
          "/app/avatar?path=" +
          encodeURIComponent("/uploads/document.html"),
        { headers },
      )
    ).status,
    404,
  );
});

test("gateway delivers subscribed automation results as local group messages with normal-user isolation and no native writes", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "automation-gateway-")),
    G = "44444444-4444-4444-8444-444444444444",
    AP = "77777777-7777-4777-8777-777777777777";
  let denied = false;
  const calls = [];
  const groups = new GroupStore(path.join(dir, "groups.json"));
  await groups.transaction((db) => {
    db.scopes[groups.scopeKey("one", W)] = [
      {
        id: G,
        title: "Group",
        issue_id: "group-issue",
        revision: 1,
        status: "active",
        agent_ids: [A],
        captain_id: A,
        project_ids: [],
        squad_ids: [],
        lanes: {},
        automations: [{ id: AP, enabled: true, since: "2026-10-19T00:00:00Z" }],
      },
    ];
  });
  const native = createServer(async (req, res) => {
    calls.push({ url: req.url, method: req.method });
    if (req.url === "/api/config")
      return output(res, 200, { server_version: "v0.4.29" });
    if (req.url === "/api/me")
      return output(res, 200, {
        id: req.headers.authorization === "Bearer mul_one" ? "one" : "two",
        name: "Member",
      });
    if (req.url === "/api/workspaces")
      return output(res, 200, [{ id: W, slug: "fixture" }]);
    if (req.url === "/api/agents")
      return output(res, 200, [{ id: A, name: "Agent" }]);
    if (req.url === `/api/autopilots/${AP}`)
      return denied
        ? output(res, 403, { error: "denied" })
        : output(res, 200, {
            autopilot: {
              id: AP,
              title: "News",
              workspace_id: W,
              assignee_type: "agent",
              assignee_id: A,
            },
          });
    if (req.url.startsWith(`/api/autopilots/${AP}/runs?`))
      return output(res, 200, {
        runs: [
          {
            id: "run-one",
            autopilot_id: AP,
            status: "completed",
            issue_id: "news-issue",
            triggered_at: "2026-10-20T09:00:00Z",
          },
        ],
      });
    if (
      req.url === "/api/issues/group-issue" ||
      req.url === "/api/issues/news-issue"
    )
      return output(res, 200, {
        id: req.url.split("/").at(-1),
        workspace_id: W,
      });
    if (req.url.startsWith("/api/issues/group-issue/comments"))
      return output(res, 200, []);
    if (req.url === "/api/issues/news-issue/comments")
      return output(res, 200, [
        {
          id: "news-comment",
          author_type: "agent",
          content: "完整每日新闻报告",
          created_at: "2026-10-20T09:01:00Z",
        },
      ]);
    output(res, 404, { error: "unexpected endpoint" });
  });
  const upstreamURL = await listen(native),
    gateway = createGateway({
      connectionId: groups.connectionId,
      upstream: upstreamURL,
      storePath: path.join(dir, "groups.json"),
      conversationPath: path.join(dir, "conversation.sqlite"),
    }),
    base = await listen(gateway);
  t.after(async () => {
    await stop(gateway);
    await stop(native);
    await rm(dir, { recursive: true, force: true });
  });
  const login = async (token) =>
    (
      await fetch(base + "/app/login/pat", {
        method: "POST",
        headers: { "X-Agent-Chat": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      })
    ).headers
      .get("set-cookie")
      .split(";")[0];
  const cookie = await login("mul_one"),
    headers = {
      Cookie: cookie,
      "X-Workspace-ID": W,
      "X-Agent-Chat": "1",
      "Content-Type": "application/json",
    };
  assert.equal(
    (await fetch(base + `/app/groups/${G}`, { headers })).status,
    200,
  );
  assert.equal(
    (
      await fetch(base + `/app/groups/${G}/automations/sync`, {
        method: "POST",
        headers,
        body: "{}",
      })
    ).status,
    202,
  );
  let page;
  for (let i = 0; i < 80; i++) {
    page = await (
      await fetch(base + `/app/groups/${G}/conversation`, { headers })
    ).json();
    if (page.messages?.some((m) => m.automation)) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  const report = page.messages.find((m) => m.automation);
  assert.equal(report.content, "完整每日新闻报告");
  assert.equal(report.automation.issue_id, "news-issue");
  assert.equal(report.comment_id, undefined);
  assert.equal(page.identifier, undefined);
  assert.ok(calls.every((c) => c.method === "GET"));
  const cookie2 = await login("mul_two");
  assert.equal(
    (
      await fetch(base + `/app/groups/${G}/conversation`, {
        headers: { ...headers, Cookie: cookie2 },
      })
    ).status,
    404,
  );
  denied = true;
  await fetch(base + `/app/groups/${G}/automations/sync`, {
    method: "POST",
    headers,
    body: "{}",
  });
  for (let i = 0; i < 80; i++) {
    page = await (
      await fetch(base + `/app/groups/${G}/conversation`, { headers })
    ).json();
    if (page.automation_access?.[AP] === false) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(page.automation_access[AP], false);
  assert.ok(!page.messages.some((m) => m.automation));
  const decorated = await (
    await fetch(base + `/app/groups/${G}`, { headers })
  ).json();
  assert.equal(decorated.last_message, undefined);
});
