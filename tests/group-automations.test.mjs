import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { IssueGroups } from "../server/issue-groups.mjs";
import { GroupStore } from "../server/groups.mjs";
const since = "2026-10-19T00:00:00Z";
async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "chat-auto-")),
    id = randomUUID(),
    a = randomUUID(),
    b = randomUUID(),
    issue = randomUUID(),
    run = randomUUID();
  const group = {
    id,
    title: "News",
    issue_id: issue,
    status: "active",
    agent_ids: ["agent"],
    captain_id: "agent",
    project_ids: [],
    lanes: {},
    automations: [
      { id: a, enabled: true, since },
      { id: b, enabled: true, since },
    ],
  };
  const reports = new Map([
    [
      a,
      [
        {
          id: run,
          autopilot_id: a,
          status: "completed",
          triggered_at: "2026-10-19T09:00:00Z",
          issue_id: "report-issue",
        },
      ],
    ],
    [
      b,
      [
        {
          id: "task-run",
          autopilot_id: b,
          status: "completed",
          triggered_at: "2026-10-19T10:00:00Z",
          task_id: "report-task",
        },
      ],
    ],
  ]);
  let denied = false,
    missing = false,
    mode = "normal",
    engine;
  const calls = [];
  const upstream = async (endpoint, init) => {
    calls.push({ endpoint, method: init?.method || "GET" });
    assert.equal(init, undefined, "delivery must never write native work");
    if (endpoint === `/api/issues/${issue}`) return { id: issue };
    if (
      endpoint ===
      `/api/issues/${issue}/comments?since=${encodeURIComponent(since)}`
    )
      return [];
    if (endpoint === "/api/issues/report-issue")
      return { id: "report-issue", workspace_id: "workspace" };
    if (endpoint === "/api/issues/report-issue/comments")
      return missing
        ? []
        : [
            {
              id: "c1",
              author_type: "member",
              content: "do not copy user instructions",
              created_at: since,
            },
            {
              id: "c2",
              author_type: "agent",
              content: "每日新闻完整报告",
              created_at: since,
            },
          ];
    if (endpoint.startsWith("/api/tasks/report-task/messages"))
      return [
        { seq: 1, type: "tool_result", output: "private tool log" },
        { seq: 2, type: "text", content: "独立任务的最终总结" },
      ];
    const m = endpoint.match(/^\/api\/autopilots\/([^/?]+)(.*)$/);
    if (m) {
      if (denied) throw Object.assign(Error("denied"), { status: 403 });
      const ap = m[1];
      if (!m[2])
        return {
          autopilot: {
            id: ap,
            title: ap === a ? "每日新闻" : "第二个自动化",
            workspace_id: "workspace",
            assignee_type: "agent",
            assignee_id: "agent",
          },
        };
      if (m[2].startsWith("/runs?")) {
        if (mode === "unlink") group.automations = [];
        if (mode === "offline") throw Error("offline");
        const offset = +new URL(endpoint, "http://fixture").searchParams.get(
          "offset",
        );
        return {
          runs: (reports.get(ap) || []).slice(offset, offset + 100),
          total: 100,
        };
      }
    }
    throw Error(endpoint);
  };
  const make = () =>
    new IssueGroups({
      file: path.join(dir, "data.sqlite"),
      getGroup: async () => group,
      bindIssue: async () => {},
      interval: 0,
    });
  engine = make();
  const k = engine.key("user", "workspace", id);
  engine.db
    .prepare(
      "INSERT INTO rooms(k,actor,workspace,group_id,data) VALUES(?,?,?,?,?)",
    )
    .run(
      k,
      "user",
      "workspace",
      id,
      JSON.stringify({
        issue_id: issue,
        created_at: since,
        sync_since: since,
        checked_at: new Date().toISOString(),
        phase: "ready",
        memory: { through: 0, items: [] },
      }),
    );
  const auth = {
    user: "user",
    workspace: "workspace",
    upstream,
    getGroup: async () => group,
  };
  const sync = () => engine.automationFeed.sync(k, group, auth);
  t.after(async () => {
    await engine.close();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    group,
    a,
    b,
    reports,
    calls,
    k,
    auth,
    sync,
    get engine() {
      return engine;
    },
    deny: () => (denied = true),
    missing: (v) => (missing = v),
    mode: (v) => (mode = v),
    reopen: async () => {
      await engine.close();
      engine = make();
    },
  };
}
test("multiple independent reports survive restart and deduplicate without group Issue writes or agent wakeups", async (t) => {
  const f = await fixture(t);
  await f.sync();
  await f.sync();
  assert.equal(f.engine.entries(f.k).length, 2);
  assert.ok(
    f.engine
      .entries(f.k)
      .every((e) => e.local_only && !e.comment_id && !e.task_id),
  );
  assert.match(f.engine.entries(f.k)[0].content, /新闻完整报告/);
  assert.equal(f.engine.entries(f.k)[1].content, "独立任务的最终总结");
  f.engine.remember("user", "workspace", f.auth.upstream);
  await f.engine.pump(f.k);
  assert.equal(f.engine.turns(f.k).length, 0);
  assert.ok(f.calls.every((c) => c.method === "GET"));
  await f.reopen();
  assert.equal(
    f.engine.automationFeed.visible(f.k, f.engine.entries(f.k)[0]),
    false,
  );
  await f.sync();
  assert.equal(f.engine.entries(f.k).length, 2);
  assert.equal(
    f.engine.automationFeed.visible(f.k, f.engine.entries(f.k)[0]),
    true,
  );
  assert.deepEqual(
    f.engine.entries(f.engine.key("other", "workspace", f.group.id)),
    [],
  );
});
test("pending runs and delayed reports pin the cursor; later completion is delivered exactly once", async (t) => {
  const f = await fixture(t);
  f.missing(true);
  f.reports.get(f.b)[0].status = "running";
  await f.sync();
  assert.equal(f.engine.entries(f.k).length, 0);
  assert.equal(f.engine.automationFeed.state(f.k, f.a).pending, 1);
  f.missing(false);
  f.reports.get(f.b)[0].status = "completed";
  await f.sync();
  assert.equal(f.engine.entries(f.k).length, 2);
  await f.sync();
  assert.equal(f.engine.entries(f.k).length, 2);
});
test("pagination ignores per-page total and never skips earlier pending reports", async (t) => {
  const f = await fixture(t);
  const rows = Array.from({ length: 105 }, (_, i) => ({
    id: `run-${i}`,
    autopilot_id: f.a,
    status: i === 104 ? "running" : "completed",
    triggered_at: new Date(Date.parse(since) + (200 - i) * 1000).toISOString(),
    result: `report-${i}`,
  }));
  f.reports.set(f.a, rows);
  f.group.automations = f.group.automations.slice(0, 1);
  await f.sync();
  assert.equal(f.engine.entries(f.k).length, 104);
  assert.ok(f.calls.some((c) => c.endpoint.includes("offset=100")));
  rows[104].status = "completed";
  await f.sync();
  assert.equal(f.engine.entries(f.k).length, 105);
});
test("revoked access hides cached deliveries; unlink/archive stop new delivery but retain independent history", async (t) => {
  const f = await fixture(t);
  await f.sync();
  f.deny();
  await f.sync();
  assert.equal(
    f.engine.automationFeed.visible(f.k, f.engine.entries(f.k)[0]),
    false,
  );
  assert.match(
    f.engine.automationFeed.status(f.k, f.group)[0].error,
    /不可访问/,
  );
  const g = await fixture(t);
  g.mode("unlink");
  await g.sync();
  assert.equal(g.engine.entries(g.k).length, 0);
  const h = await fixture(t);
  h.group.status = "archived";
  await h.sync();
  assert.equal(h.engine.entries(h.k).length, 0);
});
test("transient reader errors preserve cursors and retry without writing native state", async (t) => {
  const f = await fixture(t);
  f.mode("offline");
  await f.sync();
  assert.equal(f.engine.entries(f.k).length, 0);
  assert.equal(f.engine.automationFeed.state(f.k, f.a).through, undefined);
  f.mode("normal");
  await f.sync();
  assert.equal(f.engine.entries(f.k).length, 2);
});
test("subscriptions validate workspace, revision and actor scope, retaining binding start time on pause", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "auto-bind-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new GroupStore(path.join(dir, "groups.json")),
    id = randomUUID(),
    ap = randomUUID();
  await store.transaction((db) => {
    db.scopes[store.scopeKey("user", "workspace")] = [
      {
        id,
        title: "Group",
        revision: 1,
        agent_ids: ["a"],
        captain_id: "a",
        project_ids: [],
        squad_ids: [],
        lanes: {},
      },
    ];
  });
  let wrong = false;
  const upstream = async (endpoint, init) => {
    assert.equal(init, undefined);
    assert.equal(endpoint, `/api/autopilots/${ap}`);
    return {
      autopilot: { id: ap, workspace_id: wrong ? "other" : "workspace" },
    };
  };
  const call = (user, data) =>
    store.handle({
      user,
      workspace: "workspace",
      endpoint: `/app/groups/${id}`,
      method: "PATCH",
      data,
      upstream,
    });
  const added = (
    await call("user", {
      expected_revision: 1,
      automations: [{ id: ap, enabled: true, since: "forged" }],
    })
  ).data;
  assert.ok(Number.isFinite(Date.parse(added.automations[0].since)));
  assert.notEqual(added.automations[0].since, "forged");
  const paused = (
    await call("user", {
      expected_revision: 2,
      automations: [{ id: ap, enabled: false }],
    })
  ).data;
  assert.equal(paused.automations[0].since, added.automations[0].since);
  await assert.rejects(
    call("user", { expected_revision: 1, automations: [] }),
    (e) => e.status === 409,
  );
  await assert.rejects(
    call("other", { expected_revision: 3, automations: [] }),
    (e) => e.status === 404,
  );
  wrong = true;
  await assert.rejects(
    call("user", {
      expected_revision: 3,
      automations: [{ id: ap, enabled: true }],
    }),
    (e) => e.status === 403,
  );
});

test("completed empty reports receive an explicit source notice after a grace period", async (t) => {
  const f = await fixture(t);
  f.group.automations = f.group.automations.slice(0, 1);
  f.missing(true);
  f.reports.get(f.a)[0].completed_at = "2026-10-19T09:02:00Z";
  await f.sync();
  assert.match(f.engine.entries(f.k)[0].content, /暂无文字结果/);
  assert.equal(f.engine.automationFeed.state(f.k, f.a).pending, 0);
});

test("cached Issue reports recheck source permission after revoke, unlink, archive and restart", async (t) => {
  for (const mode of ["linked", "unlinked", "archived", "restarted"]) {
    const f = await fixture(t);
    await f.sync();
    const row = f.engine.entries(f.k).find((e) => e.automation.id === f.a);
    assert(f.engine.automationFeed.visible(f.k, row));
    const original = f.auth.upstream;
    let checks = 0;
    f.auth.upstream = async (p, init) => {
      if (p === "/api/issues/report-issue") {
        checks++;
        throw Object.assign(Error("source revoked"), { status: 403 });
      }
      return original(p, init);
    };
    if (mode === "unlinked") f.group.automations = [];
    if (mode === "archived") f.group.status = "archived";
    if (mode === "restarted") await f.reopen();
    await f.sync();
    assert(checks > 0);
    assert.equal(f.engine.automationFeed.visible(f.k, row), false, mode);
    assert.equal(
      f.engine.entries(f.k).length,
      2,
      "history is retained privately, not deleted",
    );
  }
});
test("task report source denial hides its cache while another independent report remains accessible", async (t) => {
  const f = await fixture(t);
  await f.sync();
  const original = f.auth.upstream;
  f.auth.upstream = async (p, init) => {
    if (p.startsWith("/api/tasks/report-task/messages"))
      throw Object.assign(Error("task denied"), { status: 403 });
    return original(p, init);
  };
  await f.sync();
  const entries = f.engine.entries(f.k);
  assert(
    f.engine.automationFeed.visible(
      f.k,
      entries.find((e) => e.automation.id === f.a),
    ),
  );
  assert(
    !f.engine.automationFeed.visible(
      f.k,
      entries.find((e) => e.automation.id === f.b),
    ),
  );
});
test("legacy task report provenance is resolved before enabling cached history", async (t) => {
  const f = await fixture(t);
  await f.sync();
  const row = f.engine.entries(f.k).find((e) => e.automation.id === f.b);
  delete row.automation.task_id;
  f.engine.saveEntry(row);
  await f.reopen();
  await f.sync();
  assert.equal(
    f.engine.entries(f.k).find((e) => e.id === row.id).automation.task_id,
    "report-task",
  );
  assert(f.engine.automationFeed.visible(f.k, row));
});

test("revoked reports cannot leak into unread badges or hide an accessible earlier preview", async (t) => {
  const f = await fixture(t);
  await f.sync();
  assert.equal(f.engine.decorate(f.group, "user", "workspace").unread_count, 2);
  const original = f.auth.upstream;
  f.auth.upstream = async (p, init) => {
    if (p.startsWith("/api/tasks/report-task/messages"))
      throw Object.assign(Error("denied"), { status: 403 });
    return original(p, init);
  };
  await f.sync();
  const summary = f.engine.decorate(f.group, "user", "workspace");
  assert.equal(summary.unread_count, 1);
  assert.match(summary.last_message.content, /新闻完整报告/);
  f.deny();
  await f.sync();
  assert.equal(f.engine.decorate(f.group, "user", "workspace").unread_count, 0);
});
