import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { GroupStore } from "../server/groups.mjs";

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "group-settings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "groups.json"),
    store = new GroupStore(file);
  const sessions = [];
  let counter = 0;
  const upstream = async (endpoint, init) => {
    if (endpoint === "/api/agents") return [{ id: "a" }, { id: "b" }];
    if (endpoint === "/api/projects/p" || endpoint === "/api/projects/q")
      return { id: endpoint.split("/").at(-1) };
    if (endpoint.startsWith("/api/projects/"))
      throw Object.assign(Error("project unavailable"), { status: 400 });
    if (endpoint.startsWith("/api/issues?")) return { issues: [], total: 0 };
    if (endpoint === "/api/projects")
      return { projects: [{ id: "p" }, { id: "q" }] };
    if (endpoint === "/api/chat/sessions?status=all") return sessions;
    if (endpoint === "/api/chat/sessions") {
      const session = { ...JSON.parse(init.body), id: `s${counter++}` };
      sessions.push(session);
      return session;
    }
    const session = sessions.find(
      (s) => endpoint === `/api/chat/sessions/${s.id}`,
    );
    if (session) return session;
    throw Object.assign(Error("missing"), { status: 404 });
  };
  const call = (method, endpoint = "/app/groups", data = {}, options = {}) =>
    store.handle({
      method,
      endpoint,
      data,
      user: "user",
      workspace: "workspace",
      upstream,
      ...options,
    });
  const group = (
    await call("POST", undefined, {
      title: "Team",
      agent_ids: ["a", "b"],
      captain_id: "a",
      project_ids: ["p", "q"],
    })
  ).data;
  return {
    store,
    file,
    call,
    group,
    sessions,
    upstream,
    endpoint: `/app/groups/${group.id}`,
  };
}

test("group settings persist, validate input and reject stale concurrent writes", async (t) => {
  const f = await fixture(t);
  const [one, two] = await Promise.allSettled([
    f.call("PATCH", f.endpoint, {
      expected_revision: 1,
      description: " Shared goal ",
      pinned: true,
      share_history: false,
      project_ids: ["q", "p"],
      captain_id: "b",
    }),
    f.call("PATCH", f.endpoint, { expected_revision: 1, title: "Stale" }),
  ]);
  assert.equal(one.status, "fulfilled");
  assert.equal(two.status, "rejected");
  assert.equal(two.reason.status, 409);
  const saved = (await f.call("GET", f.endpoint)).data;
  assert.equal(saved.title, "Team");
  assert.equal(saved.description, "Shared goal");
  assert.equal(saved.captain_id, "b");
  assert.equal(saved.pinned, true);
  assert.equal(saved.share_history, false);
  assert.deepEqual(saved.project_ids, ["q", "p"]);
  const reloaded = new GroupStore(f.file);
  assert.deepEqual(
    (
      await reloaded.handle({
        method: "GET",
        endpoint: f.endpoint,
        data: {},
        user: "user",
        workspace: "workspace",
        upstream: f.upstream,
      })
    ).data,
    saved,
  );
  for (const bad of [
    { agent_ids: "a" },
    { project_ids: [null] },
    { description: "x".repeat(2001) },
    { share_history: "false" },
    { pinned: 1 },
    { status: "invalid" },
    { agent_ids: ["a"], captain_id: "b" },
    { agent_ids: ["missing"] },
    { project_ids: ["foreign"] },
  ])
    await assert.rejects(
      f.call("PATCH", f.endpoint, bad),
      (e) => e.status === 400,
    );
  assert.equal((await f.call("GET", f.endpoint)).data.revision, 2);
});

test("mixed group edits isolate Orca permissions and retain Orca members through legacy link updates", async (t) => {
  const f = await fixture(t);
  const id = randomUUID();
  const bot = { key: `orca:bot:${id}`, source: "orca", native_id: id };
  const members = [{ key: "a", source: "multica", native_id: "a" }, bot];
  let enabled = false;
  let grant = true;
  f.store.orcaGroups = {
    enabled: (groupId) => enabled && groupId === f.group.id,
    authorize: async (auth, botId) => {
      if (!grant || botId !== id || auth.workspace !== "workspace")
        throw Object.assign(Error("Forbidden"), { status: 403 });
      return { name: "Orca fixture" };
    },
  };
  assert.equal(f.group.members, undefined);
  await assert.rejects(f.call("PATCH", f.endpoint, { members }), {
    status: 403,
  });
  enabled = true;
  const saved = (
    await f.call("PATCH", f.endpoint, { members, expected_revision: 1 })
  ).data;
  assert.deepEqual(saved.agent_ids, ["a"]);
  assert.equal(saved.members.at(-1).name, "Orca fixture");
  await assert.rejects(
    f.call("PATCH", f.endpoint, { members, expected_revision: 1 }),
    { status: 409 },
  );
  grant = false;
  const linked = (
    await f.call("PATCH", f.endpoint, {
      agent_ids: ["a", "b"],
      project_ids: ["q"],
    })
  ).data;
  assert.deepEqual(linked.agent_ids, ["a", "b"]);
  assert.equal(linked.members.at(-1).key, bot.key);
  enabled = false;
  const removed = (await f.call("PATCH", f.endpoint, { members: [members[0]] }))
    .data;
  assert(removed.members.every((member) => member.source === "multica"));
});

test("explicit workspace context stays distinct from the first project; archived groups reject sends", async (t) => {
  const f = await fixture(t),
    lane = f.endpoint + "/lane";
  const project = await f.call("POST", lane, {});
  const workspace = await f.call("POST", lane, { project_id: null });
  assert.notEqual(project.data.session_id, workspace.data.session_id);
  assert.deepEqual(
    f.sessions.map((s) => s.project_id),
    ["p", null],
  );
  assert.equal(
    (await f.call("POST", lane, { project_id: null })).data.session_id,
    workspace.data.session_id,
  );
  assert.equal((await f.call("GET", f.endpoint)).data.revision, 1);
  await f.call("PATCH", f.endpoint, {
    status: "archived",
    expected_revision: 1,
  });
  await assert.rejects(f.call("POST", lane, {}), (e) => e.status === 409);
  await f.call("PATCH", f.endpoint, { status: "active", expected_revision: 2 });
  assert.equal(
    (await f.call("POST", lane, {})).data.session_id,
    project.data.session_id,
  );
});

test("missing native lanes repair safely; revoked access never creates a replacement", async (t) => {
  const f = await fixture(t),
    lane = f.endpoint + "/lane";
  const first = await f.call("POST", lane, {});
  f.sessions.splice(0);
  const next = await f.call("POST", lane, {});
  assert.equal(f.sessions.length, 1);
  assert.notEqual(next.data.session_id, first.data.session_id);
  const denied = async (endpoint, init) => {
    if (endpoint.endsWith("/s1"))
      throw Object.assign(Error("denied"), { status: 403 });
    return f.upstream(endpoint, init);
  };
  await assert.rejects(
    f.call("POST", lane, {}, { upstream: denied }),
    (e) => e.status === 403,
  );
  assert.equal(f.sessions.length, 1);
});

test("group reads use the committed snapshot while a slow native lane is being created", async (t) => {
  const f = await fixture(t);
  let release, started;
  const gate = new Promise((r) => (release = r)),
    entered = new Promise((r) => (started = r));
  const upstream = async (endpoint, init) => {
    if (endpoint === "/api/chat/sessions") {
      started();
      await gate;
    }
    return f.upstream(endpoint, init);
  };
  const write = f.call("POST", f.endpoint + "/lane", {}, { upstream });
  await entered;
  try {
    const read = await Promise.race([
      f.call("GET", f.endpoint),
      new Promise((_, reject) =>
        setTimeout(
          () => reject(Error("read blocked behind native create")),
          500,
        ),
      ),
    ]);
    assert.deepEqual(read.data.lanes, {});
  } finally {
    release();
    await write;
  }
  assert.equal(
    Object.keys((await f.call("GET", f.endpoint)).data.lanes).length,
    1,
  );
  assert.equal(JSON.parse(await readFile(f.file, "utf8")).schema, 2);
});

test("lost native session creation reconciles after a group rename", async (t) => {
  const f = await fixture(t);
  const lost = async (endpoint, init) => {
    const result = await f.upstream(endpoint, init);
    if (endpoint === "/api/chat/sessions") throw Error("lost response");
    return result;
  };
  await assert.rejects(
    f.call("POST", f.endpoint + "/lane", {}, { upstream: lost }),
    /lost response/,
  );
  await f.call("PATCH", f.endpoint, { title: "Renamed", expected_revision: 1 });
  await f.call("POST", f.endpoint + "/lane", {});
  assert.equal(f.sessions.length, 1);
});

test("historical groups can be archived without inaccessible member or project reads", async (t) => {
  const f = await fixture(t);
  const upstream = async () => {
    throw Object.assign(Error("no longer accessible"), { status: 403 });
  };
  const result = await f.call(
    "PATCH",
    f.endpoint,
    { status: "archived", pinned: true, expected_revision: 1 },
    { upstream },
  );
  assert.equal(result.data.status, "archived");
  assert.equal(result.data.pinned, true);
  await assert.rejects(
    f.call("PATCH", f.endpoint, { agent_ids: ["a", "b"] }, { upstream }),
    (e) => e.status === 403,
  );
});

test("a slow group validation does not block another group's save, read watermark, or Issue binding", async (t) => {
  const f = await fixture(t);
  const other = (
    await f.call("POST", undefined, {
      title: "Other",
      agent_ids: ["a"],
      captain_id: "a",
      project_ids: [],
    })
  ).data;
  let release, entered;
  const gate = new Promise((r) => (release = r)),
    started = new Promise((r) => (entered = r));
  const first = f.call(
    "PATCH",
    f.endpoint,
    { captain_id: "a", expected_revision: 1 },
    {
      upstream: async (p, init) => {
        if (p === "/api/agents") {
          entered();
          await gate;
        }
        return f.upstream(p, init);
      },
    },
  );
  await started;
  try {
    const otherWrite = f.call("PATCH", `/app/groups/${other.id}`, {
      title: "Other saved",
      expected_revision: 1,
    });
    const timeout = new Promise((_, reject) => {
      const timer = setTimeout(
        () => reject(Error("Unrelated group save blocked")),
        1000,
      );
      timer.unref();
    });
    assert.equal(
      (await Promise.race([otherWrite, timeout])).data.title,
      "Other saved",
    );
    await f.store.bindIssue("user", "workspace", f.group.id, "record-id");
    await f.call("PUT", "/app/project-views", {
      project_id: "p",
      activity_at: "2026-10-21T01:00:00.123456789Z",
    });
  } finally {
    release();
  }
  const saved = (await first).data;
  assert.equal(
    saved.issue_id,
    "record-id",
    "concurrent Issue binding survives prepared settings commit",
  );
  assert.equal(
    (await f.call("GET", `/app/groups/${other.id}`)).data.title,
    "Other saved",
  );
  assert.equal(
    (await f.call("GET", "/app/project-views")).data.p,
    "2026-10-21T01:00:00.123456789Z",
  );
});
test("same-group writes still serialize and reject stale revisions without losing other scopes", async (t) => {
  const f = await fixture(t);
  const created = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      f.call("POST", undefined, {
        title: `Group ${i}`,
        agent_ids: ["a"],
        project_ids: [],
      }),
    ),
  );
  assert.equal((await f.call("GET")).data.length, 13);
  const writes = await Promise.allSettled(
    ["One", "Two"].map((title) =>
      f.call("PATCH", f.endpoint, { title, expected_revision: 1 }),
    ),
  );
  assert.equal(writes.filter((w) => w.status === "fulfilled").length, 1);
  assert.equal(writes.find((w) => w.status === "rejected").reason.status, 409);
  assert.equal((await f.call("GET")).data.length, 13);
  assert.equal(f.store.operations.size, 0);
});
