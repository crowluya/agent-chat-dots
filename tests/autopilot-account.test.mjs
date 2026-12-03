import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { AutopilotAccount } from "../server/autopilot-account.mjs";
const W = "11111111-1111-4111-8111-111111111111";
const id = (n) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;
function fixture(t, { count = 3, runsPer = 4 } = {}) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const account = new AutopilotAccount(db);
  const autos = Array.from({ length: count }, (_, i) => ({
    id: id(i + 1),
    title: "Autopilot " + i,
    workspace_id: W,
    status: "active",
    last_run_at: new Date(Date.UTC(2026, 9, 23, 10, 0, -i)).toISOString(),
    last_run_status: "completed",
    description: "SECRET INSTRUCTIONS",
    webhook_token: "SECRET WEBHOOK",
  }));
  const all = new Map(
    autos.map((a, i) => [
      a.id,
      Array.from({ length: runsPer }, (_, j) => ({
        id: id(1000 + i * 100 + j),
        autopilot_id: a.id,
        triggered_at: new Date(
          Date.parse(a.last_run_at) - j * 10000,
        ).toISOString(),
        completed_at: new Date(
          Date.parse(a.last_run_at) - j * 10000 + 1,
        ).toISOString(),
        status: "completed",
        issue_id: id(10000 + i * 100 + j),
        source: "schedule",
        result: { text: "INLINE MUST REQUIRE PERMISSION" },
        trigger_payload: { secret: "NEVER RETURN" },
      })),
    ]),
  );
  let denied = false,
    failSource = "",
    text = "Actual agent report",
    wrongWorkspace = false,
    changed = false;
  let active = 0,
    maxActive = 0;
  const calls = [];
  const read = async (url, meta = false) => {
    calls.push(url);
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 1));
    active--;
    const u = new URL(url, "http://test");
    if (u.pathname === "/api/autopilots")
      return {
        autopilots: autos.slice(
          Number(u.searchParams.get("offset")),
          Number(u.searchParams.get("offset")) + 100,
        ),
        total: autos.length,
      };
    const match = u.pathname.match(/^\/api\/autopilots\/([^/]+)(\/runs)?$/);
    if (match) {
      const a = autos.find((a) => a.id === match[1]);
      if (failSource === a.id)
        throw Object.assign(Error("temporary"), { status: 503 });
      return match[2]
        ? {
            runs: all
              .get(a.id)
              .slice(
                Number(u.searchParams.get("offset")),
                Number(u.searchParams.get("offset")) +
                  Number(u.searchParams.get("limit")),
              ),
            total: all.get(a.id).length,
          }
        : { autopilot: a };
    }
    if (u.pathname.endsWith("/comments"))
      return {
        data: [
          {
            author_type: "member",
            content: "DO NOT COPY USER INSTRUCTIONS",
            created_at: "2026-01-01",
          },
          {
            author_type: "agent",
            content: text + (changed ? " updated" : ""),
            created_at: "2026-01-02",
          },
        ],
        headers: {},
      };
    if (u.pathname.startsWith("/api/issues/")) {
      if (denied) throw Object.assign(Error("denied"), { status: 403 });
      return {
        id: u.pathname.split("/")[3],
        workspace_id: wrongWorkspace ? "other" : W,
        title: "Report title",
      };
    }
    throw Error("Unexpected upstream " + url);
  };
  return {
    account,
    read,
    autos,
    all,
    calls,
    get maxActive() {
      return maxActive;
    },
    deny(v) {
      denied = v;
    },
    fail(v) {
      failSource = v;
    },
    change() {
      changed = true;
    },
    wrong() {
      wrongWorkspace = true;
    },
    setText(v) {
      text = v;
    },
  };
}
test("feed returns real latest results, narrow DTOs and bounded parallel reads", async (t) => {
  const f = fixture(t, { count: 30, runsPer: 20 });
  const feed = await f.account.feed({
    user: "one",
    workspace: W,
    read: f.read,
  });
  assert.equal(feed.runs.length, 10);
  assert.equal(feed.runs[0].text, "Actual agent report");
  assert.equal(feed.runs[0].title, "Report title");
  assert.ok(feed.runs.every((r) => r.unread));
  assert.ok(f.maxActive <= 4);
  assert.ok(
    f.calls.filter((p) => p.includes("/runs?")).length < 30,
    "old sources need not all be requested",
  );
  assert.ok(!JSON.stringify(feed).includes("SECRET"));
  assert.ok(!JSON.stringify(feed).includes("DO NOT COPY"));
  assert.ok(!JSON.stringify(feed).includes("trigger_payload"));
  assert.ok(feed.has_more);
});
test("pagination does not repeat or omit tied runs across sources", async (t) => {
  const f = fixture(t, { count: 3, runsPer: 12 });
  for (const rows of f.all.values())
    for (const r of rows) r.triggered_at = "2026-10-23T10:00:00Z";
  for (const a of f.autos) a.last_run_at = "2026-10-23T10:00:00Z";
  const seen = [];
  let before = "";
  for (let page = 0; page < 5; page++) {
    const data = await f.account.feed({
      user: "one",
      workspace: W,
      read: f.read,
      before,
    });
    seen.push(...data.runs.map((r) => r.id));
    if (!data.has_more) break;
    before = data.next_cursor;
  }
  assert.equal(seen.length, 36);
  assert.equal(new Set(seen).size, 36);
});
test("read marks persist by actor and workspace; updated reports become unread again", async (t) => {
  const f = fixture(t),
    args = { user: "one", workspace: W, read: f.read };
  const initial = await f.account.feed(args),
    run = initial.runs[0];
  assert.equal(
    (await f.account.feed(args)).runs[0].unread,
    true,
    "listing must not mark read",
  );
  const report = await f.account.open({
    ...args,
    autopilot: run.autopilot_id,
    id: run.id,
  });
  assert.equal(
    (await f.account.feed(args)).runs[0].unread,
    true,
    "loading details alone does not acknowledge",
  );
  await f.account.open({
    ...args,
    autopilot: run.autopilot_id,
    id: run.id,
    mark: true,
    expected: report.revision,
  });
  assert.equal((await f.account.feed(args)).runs[0].unread, false);
  assert.equal(
    (await f.account.feed({ ...args, user: "two" })).runs[0].unread,
    true,
  );
  assert.equal(
    new AutopilotAccount(f.account.db).marks("one", W).length,
    1,
    "another instance sees persisted marks",
  );
  assert.equal(f.account.marks("one", "other").length, 0);
  f.change();
  assert.equal((await f.account.feed(args)).runs[0].unread, true);
  await assert.rejects(
    f.account.open({
      ...args,
      autopilot: run.autopilot_id,
      id: run.id,
      mark: true,
      expected: report.revision,
    }),
    (e) => e.status === 409,
  );
});
test("revoked or mismatched report permissions never expose inline output or acknowledge reads", async (t) => {
  const f = fixture(t),
    args = { user: "one", workspace: W, read: f.read };
  const run = (await f.account.feed(args)).runs[0];
  f.deny(true);
  const denied = await f.account.feed(args);
  assert.ok(denied.runs.every((r) => !r.available && r.text === ""));
  assert.ok(!JSON.stringify(denied).includes("INLINE"));
  await assert.rejects(
    f.account.open({
      ...args,
      autopilot: run.autopilot_id,
      id: run.id,
      mark: true,
      expected: run.revision,
    }),
    (e) => e.status === 403,
  );
  assert.equal(f.account.marks("one", W).length, 0);
  f.deny(false);
  f.wrong();
  assert.ok((await f.account.feed(args)).runs.every((r) => !r.available));
});
test("partial run failures are explicit and do not advance the global cursor", async (t) => {
  const f = fixture(t);
  f.fail(f.autos[1].id);
  const feed = await f.account.feed({
    user: "one",
    workspace: W,
    read: f.read,
  });
  assert.equal(feed.partial.length, 1);
  assert.equal(feed.has_more, false);
  assert.equal(feed.next_cursor, null);
  assert.ok(feed.runs.length);
});
test("read identifiers, cursor and content bounds are enforced", async (t) => {
  const f = fixture(t),
    args = { user: "one", workspace: W, read: f.read };
  await assert.rejects(
    f.account.feed({ ...args, before: "invalid" }),
    (e) => e.status === 400,
  );
  await assert.rejects(
    f.account.open({ ...args, autopilot: "../bad", id: id(1) }),
    (e) => e.status === 400,
  );
  f.setText("x".repeat(150000));
  const feed = await f.account.feed(args);
  assert.ok(feed.runs.every((r) => r.text.length === 360 && r.truncated));
  const r = feed.runs[0],
    report = await f.account.open({
      ...args,
      autopilot: r.autopilot_id,
      id: r.id,
    });
  assert.equal(report.text.length, 100000);
});
test("run-only output is read from authorized task messages and failed runs keep their failure reason", async (t) => {
  const f = fixture(t, { count: 1, runsPer: 1 }),
    run = f.all.get(f.autos[0].id)[0];
  run.issue_id = null;
  run.task_id = id(20000);
  run.result = null;
  let taskDenied = false;
  const read = async (url, meta) => {
    if (url.startsWith("/api/tasks/")) {
      if (taskDenied) throw Object.assign(Error("denied"), { status: 403 });
      return [
        { task_id: run.task_id, seq: 1, type: "text", content: "Actual task " },
        {
          task_id: run.task_id,
          seq: 2,
          type: "tool_use",
          input: { secret: "DO NOT RETURN TOOL INPUT" },
        },
        { task_id: run.task_id, seq: 3, type: "text", content: "final report" },
      ];
    }
    return f.read(url, meta);
  };
  const args = { user: "one", workspace: W, read };
  const feed = await f.account.feed(args);
  assert.equal(feed.runs[0].text, "Actual task \n\nfinal report");
  assert.ok(!JSON.stringify(feed).includes("DO NOT RETURN"));
  taskDenied = true;
  assert.equal((await f.account.feed(args)).runs[0].available, false);
  taskDenied = false;
  run.status = "failed";
  run.failure_reason = "Actual execution failure";
  assert.equal(
    (await f.account.feed(args)).runs[0].text,
    "Actual execution failure",
  );
});
