import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, unlink, symlink } from "node:fs/promises";
import path from "node:path";
import { createServer } from "node:http";
import { filesFixture, ids } from "./helpers/files-fixture.mjs";
import { createRuntimeFileAgent } from "../server/runtime-file-agent.mjs";
async function setup(t, options = {}) {
  const f = await filesFixture({
    emptyRegistry: true,
    wholeComputer: true,
    withoutAgents: true,
    directBrowsing: true,
    ...options,
  });
  t.after(() => f.close());
  f.roots = () =>
    f.request("/app/runtime-files/query", {
      computer_id: ids.runtime,
      action: "roots",
    });
  f.query = (b, action, name) =>
    f.request("/app/runtime-files/query", {
      computer_id: ids.runtime,
      runtime_id: ids.runtime,
      binding_version: b.binding_version,
      root_id: b.roots[0].id,
      action,
      path: name,
    });
  return f;
}
test("first open without any grant file, Agent or conversation lists the computer and previews actual Markdown without writing authorization", async (t) => {
  const f = await setup(t);
  await unlink(f.registry);
  f.calls.length = 0;
  const r = await f.roots();
  assert.equal(r.status, 200, await r.clone().text());
  const b = await r.json();
  assert.equal(b.direct_browsing, true);
  assert.deepEqual(
    b.roots.map((r) => r.id),
    ["computer"],
  );
  const list = await f.query(b, "list", "");
  assert.equal(list.status, 200);
  assert((await list.json()).entries.some((e) => e.name === "project"));
  const preview = await f.query(b, "preview", "project/README.md");
  assert.equal(preview.status, 200);
  assert.match((await preview.json()).text, /Project notes/);
  assert.equal((await f.roots()).status, 200);
  await assert.rejects(readFile(f.registry), (e) => e.code === "ENOENT");
  assert(!f.calls.some((c) => /^\/api\/(?:agents|chat|issues)/.test(c.p)));
  assert(f.calls.every((c) => c.method === "GET"));
});
test("direct owner browsing neither promotes nor mutates old Agent grants and never enables the Agent reader", async (t) => {
  const f = await setup(t, { withoutAgents: false });
  const before = await readFile(f.registry, "utf8");
  assert.equal((await f.roots()).status, 200);
  assert.equal(await readFile(f.registry, "utf8"), before);
  const agentRequest = await f.request("/app/runtime-files/query", {
    ...f.scope,
    action: "roots",
  });
  assert.equal(agentRequest.status, 200);
  assert.equal((await agentRequest.json()).roots.length, 0);
});
test("a public or shared runtime belonging to another user never gets automatic computer access", async (t) => {
  const f = await setup(t);
  f.runtime.owner_id = ids.other;
  for (const visibility of ["private", "public"]) {
    f.runtime.visibility = visibility;
    f.runtime.shared_with = visibility === "private" ? [ids.user] : [];
    const r = await f.roots();
    assert.equal(r.status, 200);
    const b = await r.json();
    assert.equal(b.direct_browsing, false);
    assert.equal(b.roots.length, 0);
  }
  f.runtime.shared_with = [];
  f.runtime.visibility = "private";
  assert.equal((await f.roots()).status, 403);
});
test("offline or mismatched local machine proof never mounts this server filesystem for a different runtime", async (t) => {
  const f = await setup(t);
  for (const proof of [
    false,
    { daemon_id: ids.other, workspaces: [{ id: ids.workspace }] },
    { daemon_id: ids.daemon, workspaces: [{ id: ids.other }] },
  ]) {
    f.control.localDaemon = proof;
    const r = await f.roots();
    assert.equal(r.status, 200);
    assert.equal((await r.json()).roots.length, 0);
  }
});
test("direct browsing retains login, workspace and CSRF checks and rejects mixed scopes", async (t) => {
  const f = await setup(t);
  assert.equal(
    (
      await f.request(
        "/app/runtime-files/query",
        { computer_id: ids.runtime, action: "roots" },
        "POST",
        { Cookie: "" },
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await f.request(
        "/app/runtime-files/query",
        { computer_id: ids.runtime, action: "roots" },
        "POST",
        { "X-Workspace-ID": ids.other },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await f.request(
        "/app/runtime-files/query",
        { computer_id: ids.runtime, action: "roots" },
        "POST",
        { "X-Agent-Chat": "", Origin: "https://attacker.invalid" },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await f.request("/app/runtime-files/query", {
        computer_id: ids.runtime,
        agent_id: ids.agent,
        action: "roots",
      })
    ).status,
    400,
  );
});
test("direct access still blocks credentials, traversal, symlinks and non-file operations", async (t) => {
  const f = await setup(t);
  const b = await (await f.roots()).json();
  await writeFile(path.join(f.root, ".env"), "PRIVATE_TEST");
  await symlink(f.root, path.join(f.dir, "alias"));
  for (const [name, status] of [
    ["project/.env", 403],
    ["alias/README.md", 403],
    ["../escape", 400],
    ["/etc/passwd", 400],
  ]) {
    const r = await f.query(b, "preview", name);
    assert.equal(r.status, status);
    assert(!(await r.text()).includes("PRIVATE_TEST"));
  }
  assert.equal((await f.query(b, "delete", "project/README.md")).status, 400);
});
test("machine identity loss and ownership changes invalidate already open direct bindings before returning data", async (t) => {
  const f = await setup(t);
  const b = await (await f.roots()).json();
  let proofCalls = 0;
  Object.defineProperty(f.control, "localDaemon", {
    configurable: true,
    get() {
      return ++proofCalls === 1
        ? { daemon_id: ids.daemon, workspaces: [{ id: ids.workspace }] }
        : false;
    },
  });
  const denied = await f.query(b, "preview", "project/README.md");
  assert.equal(denied.status, 409);
  assert(!(await denied.text()).includes("Project notes"));
  delete f.control.localDaemon;
  f.runtime.owner_id = ids.other;
  f.runtime.visibility = "public";
  assert.equal((await f.query(b, "preview", "project/README.md")).status, 403);
});
test("an owner can immediately browse a registered remote connector without an account grant, retaining signed runtime scope", async (t) => {
  const f = await setup(t),
    token = "direct-remote-test-".repeat(4),
    server = createRuntimeFileAgent({
      id: ids.machine,
      token,
      roots: [{ id: "computer", path: f.dir, access_scope: "computer" }],
    });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  const config = {
    hosts: [
      {
        id: ids.machine,
        label: "Remote fixture",
        workspace_id: ids.workspace,
        daemon_id: ids.daemon,
        user_ids: [ids.user],
        url: `http://127.0.0.1:${server.address().port}`,
        token,
        roots: [
          {
            id: "computer",
            access_scope: "computer",
            agent_ids: [],
            viewer_grants: [],
          },
        ],
      },
    ],
  };
  await writeFile(f.registry, JSON.stringify(config));
  const before = await readFile(f.registry, "utf8");
  const b = await (await f.roots()).json();
  assert.equal(b.direct_browsing, true);
  assert.equal(b.roots.length, 1);
  const r = await f.query(b, "preview", "project/README.md");
  assert.equal(r.status, 200);
  assert.match((await r.json()).text, /Project notes/);
  assert.equal(await readFile(f.registry, "utf8"), before);
});
