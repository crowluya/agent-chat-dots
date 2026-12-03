import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createGateway } from "../server/gateway.mjs";
const W = "11111111-1111-4111-8111-111111111111",
  A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  R = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  I = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const listen = async (s) => {
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${s.address().port}`;
};
const stop = async (s) => {
  s.closeAllConnections();
  await new Promise((r) => s.close(r));
  await s.gatewayClosed;
};
test("gateway scopes persisted result reads to the signed-in member and workspace, with CSRF and fresh report authorization", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "autopilot-account-"));
  let denied = false,
    version = 1;
  const writes = [];
  const upstream = createServer((req, res) => {
    const u = new URL(req.url, "http://fixture");
    const send = (v, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(v));
    };
    if (req.method !== "GET") writes.push(req.url);
    if (u.pathname === "/api/config")
      return send({ server_version: "v0.4.29" });
    if (u.pathname === "/api/me")
      return send({
        id: req.headers.authorization === "Bearer mul_one" ? "one" : "two",
        name: "QA",
      });
    if (u.pathname === "/api/workspaces") return send([{ id: W, slug: "qa" }]);
    if (u.pathname === "/api/autopilots")
      return send({
        autopilots: [
          {
            id: A,
            title: "Digest",
            workspace_id: W,
            last_run_at: "2026-10-23T00:00:00Z",
            last_run_status: "completed",
          },
        ],
        total: 1,
      });
    if (u.pathname === `/api/autopilots/${A}`)
      return send({ autopilot: { id: A, workspace_id: W, title: "Digest" } });
    if (u.pathname === `/api/autopilots/${A}/runs`)
      return send({
        runs: [
          {
            id: R,
            autopilot_id: A,
            status: "completed",
            triggered_at: "2026-10-23T00:00:00Z",
            issue_id: I,
            result: { text: "private inline" },
          },
        ],
        total: 1,
      });
    if (u.pathname === `/api/issues/${I}`)
      return denied
        ? send({ error: "denied" }, 403)
        : send({ id: I, workspace_id: W, title: "Report" });
    if (u.pathname === `/api/issues/${I}/comments`)
      return send([
        {
          author_type: "agent",
          created_at: "2026-10-23T00:00:01Z",
          content: "Actual report version " + version,
        },
      ]);
    return send({}, 404);
  });
  const origin = await listen(upstream),
    gateway = createGateway({
      upstream: origin,
      storePath: path.join(dir, "groups.json"),
      conversationPath: path.join(dir, "chat.sqlite"),
    });
  const base = await listen(gateway);
  t.after(async () => {
    await stop(gateway);
    await stop(upstream);
    await rm(dir, { recursive: true, force: true });
  });
  const login = async (token) => {
    const r = await fetch(base + "/app/login/pat", {
      method: "POST",
      headers: { "X-Agent-Chat": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    assert.equal(r.status, 200);
    return r.headers.get("set-cookie").split(";")[0];
  };
  const c1 = await login("mul_one"),
    c2 = await login("mul_two"),
    headers = (c) => ({
      Cookie: c,
      "X-Workspace-ID": W,
      "X-Agent-Chat": "1",
      "Content-Type": "application/json",
    });
  const feed = async (c) => {
    const r = await fetch(base + "/app/autopilot-feed", {
      headers: headers(c),
    });
    assert.equal(r.status, 200);
    return r.json();
  };
  assert.equal((await feed(c1)).runs[0].text, "Actual report version 1");
  assert.equal((await feed(c1)).runs[0].unread, true);
  const body = JSON.stringify({
    autopilot_id: A,
    run_id: R,
    revision: (await feed(c1)).runs[0].revision,
  });
  const bad = { ...headers(c1) };
  delete bad["X-Agent-Chat"];
  assert.equal(
    (
      await fetch(base + "/app/autopilot-read", {
        method: "POST",
        headers: bad,
        body,
      })
    ).status,
    403,
  );
  assert.equal((await feed(c1)).runs[0].unread, true);
  const opened = await fetch(
    base + `/app/autopilot-report?autopilot=${A}&run=${R}`,
    { headers: headers(c1) },
  );
  assert.equal((await opened.json()).text, "Actual report version 1");
  assert.equal(
    (
      await fetch(base + "/app/autopilot-read", {
        method: "POST",
        headers: headers(c1),
        body,
      })
    ).status,
    200,
  );
  assert.equal((await feed(c1)).runs[0].unread, false);
  assert.equal((await feed(c2)).runs[0].unread, true);
  denied = true;
  const hidden = await feed(c1);
  assert.equal(hidden.runs[0].available, false);
  assert.equal(hidden.runs[0].text, "");
  assert.equal(
    (
      await fetch(base + "/app/autopilot-read", {
        method: "POST",
        headers: headers(c2),
        body,
      })
    ).status,
    403,
  );
  denied = false;
  version = 2;
  assert.equal((await feed(c1)).runs[0].unread, true);
  assert.equal((await feed(c2)).runs[0].unread, true);
  const blocked = await fetch(base + "/app/autopilot-feed", {
    headers: {
      ...headers(c1),
      "X-Workspace-ID": "22222222-2222-4222-8222-222222222222",
    },
  });
  assert.equal(blocked.status, 403);
  assert.equal(
    writes.length,
    0,
    "reading and marking never trigger or mutate native automations",
  );
});
