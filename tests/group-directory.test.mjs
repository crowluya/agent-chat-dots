import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { GroupStore } from "../server/groups.mjs";
import {
  resolveGroupLinks,
  projectSquads,
  squadDetails,
} from "../server/group-directory.mjs";

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "group-links-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [],
    store = new GroupStore(path.join(dir, "groups.json"));
  let denied = false;
  const upstream = async (endpoint, init) => {
    assert.equal(
      init,
      undefined,
      "directory must never write to native resources",
    );
    calls.push(endpoint);
    if (denied) throw Object.assign(Error("forbidden"), { status: 403 });
    if (endpoint === "/api/agents")
      return [{ id: "a" }, { id: "b" }, { id: "c", archived_at: "yesterday" }];
    if (endpoint === "/api/projects") return { projects: [{ id: "p" }] };
    if (endpoint === "/api/projects/p") return { id: "p" };
    if (endpoint.startsWith("/api/issues?"))
      return {
        issues: [{ project_id: "p", assignee_type: "squad", assignee_id: "s" }],
        total: 1,
      };
    if (endpoint === "/api/squads/s")
      return {
        id: "s",
        name: "真实小队",
        leader_id: "b",
        instructions: "先审查再转交",
      };
    if (endpoint === "/api/squads/s/members")
      return [
        { member_id: "a", member_type: "agent", role: "开发" },
        { member_id: "c", member_type: "agent" },
        { member_id: "human", member_type: "member", role: "验收" },
      ];
    throw Object.assign(Error("missing"), { status: 404 });
  };
  const call = (method, endpoint, data = {}) =>
    store.handle({
      method,
      endpoint,
      data,
      user: "u",
      workspace: "w",
      upstream,
    });
  return {
    call,
    calls,
    upstream,
    store,
    deny: () => {
      denied = true;
    },
  };
}

test("project binding imports squads, leader and active Agents once; preview is read-only and unlink preserves members", async (t) => {
  const f = await fixture(t);
  const preview = (
    await f.call("POST", "/app/groups/links", {
      project_ids: ["p"],
      squad_ids: ["s"],
      agent_ids: ["a"],
    })
  ).data;
  assert.deepEqual(preview.agent_ids, ["a", "b"]);
  assert.deepEqual(preview.squad_ids, ["s"]);
  assert.deepEqual((await f.call("GET", "/app/groups")).data, []);
  const group = (
    await f.call("POST", "/app/groups", {
      title: "群",
      agent_ids: ["a"],
      project_ids: ["p"],
    })
  ).data;
  assert.deepEqual(group.agent_ids, ["a", "b"]);
  assert.deepEqual(group.squad_ids, ["s"]);
  assert.deepEqual(group.project_squads, { p: ["s"] });
  const endpoint = `/app/groups/${group.id}`;
  const detail = (await f.call("GET", endpoint + "/squads")).data.squads[0];
  assert.equal(detail.name, "真实小队");
  assert.equal(detail.members.length, 3);
  assert.equal(detail.instructions, "先审查再转交");
  const updated = (
    await f.call("PATCH", endpoint, { project_ids: [], expected_revision: 1 })
  ).data;
  assert.deepEqual(updated.agent_ids, ["a", "b"]);
  assert.deepEqual(updated.squad_ids, ["s"]);
  assert.deepEqual(updated.project_squads, {});
  await assert.rejects(f.call("DELETE", endpoint), (e) => e.status === 405);
  await f.call("PATCH", endpoint, { status: "archived", expected_revision: 2 });
  f.deny();
  assert.equal((await f.call("GET", endpoint)).data.status, "archived");
  await f.call("PATCH", endpoint, { status: "active", expected_revision: 3 });
  assert.deepEqual((await f.call("GET", endpoint)).data.agent_ids, ["a", "b"]);
});

test("denied project or squad reads leave settings unchanged and show retriable errors", async (t) => {
  const f = await fixture(t);
  const group = (
    await f.call("POST", "/app/groups", { title: "群", agent_ids: ["a"] })
  ).data;
  f.deny();
  await assert.rejects(
    f.call("PATCH", `/app/groups/${group.id}`, {
      project_ids: ["p"],
      expected_revision: 1,
    }),
    (e) => e.status === 403,
  );
  const latest = (await f.call("GET", `/app/groups/${group.id}`)).data;
  assert.equal(latest.revision, 1);
  assert.deepEqual(latest.project_ids, []);
  assert.match((await squadDetails(["s"], f.upstream))[0].error, /不可访问/);
});

test("project squad discovery paginates, verifies project ownership and never infers matching names", async () => {
  const offsets = [];
  const upstream = async (endpoint) => {
    if (endpoint.startsWith("/api/projects/"))
      return { id: "p", title: "同名小队" };
    const url = new URL(endpoint, "http://test");
    const offset = +url.searchParams.get("offset");
    offsets.push(offset);
    return offset
      ? {
          issues: [
            { project_id: "p", assignee_type: "squad", assignee_id: "s2" },
          ],
          total: 101,
        }
      : {
          issues: Array.from({ length: 100 }, () => ({
            project_id: "p",
            assignee_type: "squad",
            assignee_id: "s1",
          })).concat([]),
          total: 101,
        };
  };
  assert.deepEqual(await projectSquads(["p"], upstream), { p: ["s1", "s2"] });
  assert.deepEqual(offsets, [0, 100]);
  assert.deepEqual(
    await projectSquads(["p"], async (e) =>
      e.startsWith("/api/projects/")
        ? { id: "p", title: "同名小队" }
        : {
            issues: [
              {
                project_id: "other",
                assignee_type: "squad",
                assignee_id: "foreign",
              },
            ],
            total: 1,
          },
    ),
    { p: [] },
  );
});

test("member overflow and archived squads fail atomically instead of silently dropping members", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    resolveGroupLinks(
      {
        squad_ids: ["s"],
        agent_ids: Array.from({ length: 30 }, (_, i) => `x${i}`),
      },
      f.upstream,
    ),
    (e) => e.status === 400,
  );
  await assert.rejects(
    resolveGroupLinks({ squad_ids: ["s"] }, async (e) =>
      e.endsWith("/members") ? [] : { id: "s", archived_at: "yesterday" },
    ),
    (e) => e.status === 400,
  );
});

test("directory error responses do not erase valid roster configuration", async (t) => {
  const f = await fixture(t);
  const group = (
    await f.call("POST", "/app/groups", {
      title: "群",
      squad_ids: ["s"],
      agent_ids: ["a"],
    })
  ).data;
  f.deny();
  const response = await f.call("GET", `/app/groups/${group.id}/squads`);
  assert.equal(response.status, 200);
  assert.match(response.data.squads[0].error, /不可访问/);
  assert.deepEqual(
    (await f.call("GET", `/app/groups/${group.id}`)).data.squad_ids,
    ["s"],
  );
});

test("partial squad read failures expose status so transient errors can retain a roster without retaining denied data", async () => {
  const details = await squadDetails(
    ["temporary", "denied", "removed"],
    async (endpoint) => {
      const status = endpoint.includes("temporary")
        ? 503
        : endpoint.includes("denied")
          ? 403
          : 404;
      throw Object.assign(Error("unavailable"), { status });
    },
  );
  assert.deepEqual(
    details.map((s) => s.error_status),
    [503, 403, 404],
  );
  assert.ok(details.every((s) => !s.members));
});
