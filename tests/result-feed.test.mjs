import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { ResultFeed } from "../server/result-feed.mjs";
const room = "direct/" + randomUUID(),
  group = "group/" + randomUUID(),
  orca = "orca/bot/" + "a".repeat(32);
function setup(t) {
  const db = new DatabaseSync(":memory:");
  let service = new ResultFeed(db);
  t.after(() => {
    service.close();
    db.close();
  });
  const agent = randomUUID(),
    id = randomUUID(),
    at = new Date().toISOString();
  const row = {
    workspace_id: "ws",
    creator_type: "agent",
    creator_id: agent,
    assignee_type: "agent",
    assignee_id: agent,
    id,
    identifier: "QA-1",
    status: "in_progress",
    created_at: at,
    updated_at: at,
  };
  const comments = [],
    tasks = [];
  const auth = {
    valid: () => true,
    workspace: "ws",
    read: async (path) => {
      if (path === "/api/issues/" + id || path === "/api/issues/QA-1")
        return row;
      if (path === "/api/issues/" + id + "/comments?recent=10") return comments;
      if (path === "/api/agents/" + agent + "/tasks?limit=50") return tasks;
      throw Error("unexpected read");
    },
    goal: async () => ({ goal: { objective: "demo", status: "active" } }),
  };
  const bind = { action: "bind", room, ref: "QA-1", at, agent, auto: true };
  const run = (input, scope = "user") => service.handle(scope, auth, input);
  return {
    db,
    bind,
    row,
    agent,
    comments,
    tasks,
    auth,
    run,
    restart() {
      service.close();
      service = new ResultFeed(db);
    },
  };
}
test("review delivers the assignee comment once, read state survives restart and a rerun can deliver again", async (t) => {
  const { bind, row, comments, run, restart, agent } = setup(t);
  assert.equal((await run(bind)).events.length, 0);
  row.status = "in_review";
  comments.push(
    {
      id: "video",
      author_type: "agent",
      author_id: agent,
      created_at: row.created_at,
      attachments: [{ id: "file" }],
    },
    {
      id: "other",
      author_type: "member",
      created_at: new Date().toISOString(),
    },
  );
  const [a, b] = await Promise.all([run(), run()]);
  assert.equal(a.events[0].comment, "video");
  assert.deepEqual(a, b);
  assert.equal(a.events.length, 1);
  await run({ action: "read", id: a.events[0].id, room });
  restart();
  row.status = "done";
  const after = await run();
  assert.equal(after.events.length, 1);
  assert.equal(after.events[0].seen, 1);
  assert.equal(after.events[0].status, "done");
  row.status = "in_progress";
  await run();
  row.status = "done";
  assert.equal((await run()).events.length, 2);
});
test("no automatic cross-room mirroring, manual opt-in, settings and read isolated", async (t) => {
  const { bind, row, run } = setup(t);
  row.status = "blocked";
  await run(bind);
  assert.equal((await run({ ...bind, room: orca })).events.length, 1);
  await run({
    action: "settings",
    room: orca,
    settings: { failure: false, files: false, desktop: true },
  });
  assert.equal(
    (await run({ ...bind, room: orca, auto: false })).events.length,
    1,
  );
  row.status = "done";
  const next = await run();
  assert.equal(next.events.filter((r) => r.room === orca).length, 1);
  assert.equal(next.settings[orca].files, false);
  assert.equal((await run(undefined, "stranger")).events.length, 0);
  assert.equal(
    (await run({ action: "unbind", ref: row.id, room: orca })).watches.length,
    1,
  );
  assert.equal(
    (await run({ ...bind, room: orca, auto: false })).watches.length,
    2,
  );
});
test("group subscriptions and receipts stay dormant across restart and never crowd out private results", async (t) => {
  const { db, bind, row, auth, run, restart } = setup(t);
  const groups = [group, "orca/group/" + "c".repeat(32)];
  const read = auth.read;
  let reads = 0;
  auth.read = (path) => {
    reads++;
    return read(path);
  };
  for (const room of groups) {
    for (const auto of [true, false])
      await assert.rejects(run({ ...bind, room, auto }), { status: 400 });
    await assert.rejects(
      run({ action: "settings", room, settings: { desktop: true } }),
      { status: 400 },
    );
    db.prepare("INSERT INTO result_watches VALUES(?,?,?,?)").run("user", room, row.id, "{}");
    db.prepare("INSERT INTO result_preferences VALUES(?,?,?)").run("user", room, '{"desktop":true}');
  }
  restart();
  assert.deepEqual(await run(), { events: [], watches: [], settings: {} });
  assert.equal(reads, 0);
  row.status = "done";
  const first = await run(bind);
  assert.equal(first.watches.length, 1);
  assert.equal(first.events[0].room, room);
  const old = db.prepare("INSERT INTO result_events(scope,room,issue,data) VALUES(?,?,?,?)");
  for (let i = 0; i < 301; i++) old.run("user", groups[i % 2], row.id, "{}");
  restart();
  assert.deepEqual(await run(), first);
  assert.equal(db.prepare("SELECT count(*) AS n FROM result_events").get().n, 302);
});
test("unrelated agents, stale references, access revocation and invalid parameters", async (t) => {
  const { bind, auth, row, run } = setup(t);
  for (const patch of [{ at: "2000-01-01" }, { agent: "another" }])
    assert.equal((await run({ ...bind, ...patch })).watches.length, 0);
  await assert.rejects(run({ ...bind, ref: "../hello" }));
  await assert.rejects(run({ ...bind, room: "group/.." }));
  row.status = "done";
  await run(bind);
  row.workspace_id = "other";
  assert.deepEqual((await run()).events, []);
  row.workspace_id = "ws";
  auth.valid = () => false;
  await assert.rejects(run(), { status: 401 });
});
test("Orca goals, progress subscription, and task failure independent of issue state", async (t) => {
  const { bind, auth, tasks, row, run } = setup(t);
  await run({ action: "settings", room: orca, settings: { progress: true } });
  assert.equal(
    (await run({ action: "goal", room: orca })).events[0].status,
    "active",
  );
  auth.goal = async () => ({ goal: { status: "complete", objective: "demo" } });
  assert.equal((await run()).events[1].status, "complete");
  tasks.push({
    issue_id: row.id,
    status: "failed",
    created_at: row.created_at,
  });
  assert.equal((await run(bind)).events.at(-1).status, "failed");
});
test("a follow-up review is silent and a delayed file enriches one receipt", async (t) => {
  const { run, comments, row, agent, bind } = setup(t);
  row.status = "blocked";
  comments.push({
    id: "report",
    author_type: "agent",
    author_id: agent,
    created_at: "2026-01-01",
  });
  const first = await run(bind);
  comments.push({ ...comments[0], id: "follow-up", created_at: "2026-01-02" });
  const after = await run();
  assert.deepEqual(first.events, after.events);
  row.status = "in_review";
  const review = await run();
  const id = review.events.at(-1).id;
  await run({ action: "read", room, id });
  comments.push({
    ...comments[0],
    id: "file",
    created_at: "2026-01-03",
    attachments: [{ id: "video" }],
  });
  const latest = await run();
  assert.equal(latest.events.length, 2);
  assert.equal(latest.events.at(-1).id, id);
  assert.equal(latest.events.at(-1).seen, 0);
  assert.equal(latest.events.at(-1).comment, "file");
});

test("authorized issue titles follow renames on existing receipts without duplicate or read reset", async (t) => {
  const { run, bind, row, restart } = setup(t);
  row.status = "done";
  row.last_activity_at = row.updated_at;
  const receipt = (await run(bind)).events[0];
  await run({ action: "read", id: receipt.id, room });
  restart();
  row.title = "Updated title";
  const { events } = await run();
  assert.deepEqual(events, [{ ...receipt, title: row.title, seen: 1 }]);
  row.workspace_id = "different";
  assert.deepEqual((await run()).events, []);
});
