import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { filesFixture, ids } from "./helpers/files-fixture.mjs";
import { createRuntimeFileAgent } from "../server/runtime-file-agent.mjs";
const endpoint = "/app/runtime-files/settings";
async function setup(t, options = { emptyRegistry: true }) {
  const f = await filesFixture(options);
  t.after(() => f.close());
  f.op = (action, data = {}) =>
    f.request(endpoint + action, { runtime_id: ids.runtime, ...data });
  f.settings = async () => {
    const r = await f.request(endpoint + "?runtime_id=" + ids.runtime);
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  };
  f.prepare = async (data = { base_id: "home", path: "project" }) => {
    const r = await f.op("/prepare", data);
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  };
  f.grant = (c, data = {}) =>
    f.op("/grant", {
      candidate_id: c.candidate_id,
      revision: c.revision,
      confirmed: true,
      computer_confirmed: true,
      request_id: randomUUID(),
      ...data,
    });
  f.roots = async () => {
    const r = await f.request("/app/runtime-files/query", {
      computer_id: ids.runtime,
      action: "roots",
    });
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  };
  f.preview = (b) =>
    f.request("/app/runtime-files/query", {
      computer_id: ids.runtime,
      action: "preview",
      runtime_id: ids.runtime,
      binding_version: b.binding_version,
      root_id: b.roots[0].id,
      path: "README.md",
    });
  return f;
}
test("runtime files grant, preview and revoke without any Agent or conversation; Agent archival/unbinding has no effect", async (t) => {
  const f = await setup(t);
  f.agent.archived_at = new Date().toISOString();
  f.agent.runtime_id = null;
  f.calls.length = 0;
  const settings = await f.settings();
  assert.equal(settings.can_manage, true);
  assert(!("agent_id" in settings));
  const c = await f.prepare();
  assert(!("agent" in c));
  assert.equal((await f.grant(c)).status, 200);
  const b = await f.roots();
  const preview = await f.preview(b);
  assert.equal(preview.status, 200);
  assert.match((await preview.json()).text, /Project notes/);
  assert(
    !f.calls.some((c) => /^\/api\/(?:agents|chat|issues)/.test(c.p)),
    JSON.stringify(f.calls),
  );
  const config = JSON.parse(await readFile(f.registry, "utf8")),
    root = config.hosts[0].roots[0];
  assert.equal(root.ui_grants.length, 0);
  assert.equal(root.viewer_grants[0].runtime_id, ids.runtime);
  assert(!("agent_id" in root.viewer_grants[0]));
  const fresh = await f.settings();
  assert.equal(
    (
      await f.op("/revoke", {
        root_id: root.id,
        revision: fresh.revision,
        confirmed: true,
        request_id: randomUUID(),
      })
    ).status,
    200,
  );
  assert.equal((await f.preview(b)).status, 403);
});
test("legacy Agent grants never become account grants, and account grants never grant access through an Agent", async (t) => {
  const f = await setup(t, {});
  assert.equal((await f.roots()).roots.length, 0);
  const before = JSON.parse(await readFile(f.registry, "utf8"));
  const c = await f.prepare();
  assert.equal((await f.grant(c)).status, 200);
  const registry = JSON.parse(await readFile(f.registry, "utf8"));
  assert.deepEqual(registry.hosts[0].roots[0], before.hosts[0].roots[0]);
  const legacy = await f.request("/app/runtime-files/query", {
    ...f.scope,
    action: "roots",
  });
  const old = await legacy.json();
  assert.deepEqual(
    old.roots.map((r) => r.id),
    ["project"],
  );
  const independent = await f.roots();
  assert.equal(independent.roots.length, 1);
  assert.notEqual(independent.roots[0].id, "project");
  const prepared = await f.prepare();
  assert.equal(
    (
      await f.request(endpoint + "/grant", {
        agent_id: ids.agent,
        candidate_id: prepared.candidate_id,
        revision: prepared.revision,
        request_id: randomUUID(),
        confirmed: true,
      })
    ).status,
    409,
  );
});
test("runtime account access requires runtime visibility and preserves ownership, workspace, daemon, login and CSRF checks", async (t) => {
  const f = await setup(t);
  const c = await f.prepare();
  assert.equal((await f.grant(c)).status, 200);
  const b = await f.roots();
  f.runtime.owner_id = ids.other;
  f.runtime.visibility = "private";
  const denied = await f.request("/app/runtime-files/query", {
    computer_id: ids.runtime,
    action: "roots",
  });
  assert.equal(denied.status, 403);
  f.runtime.visibility = "public";
  assert.equal((await f.roots()).roots.length, 0);
  assert.equal(
    (await f.op("/prepare", { base_id: "home", path: "project" })).status,
    403,
  );
  f.runtime.owner_id = ids.user;
  f.runtime.daemon_id = ids.other;
  assert.equal((await f.roots()).roots.length, 0);
  assert.equal((await f.preview(b)).status, 403);
  f.runtime.daemon_id = ids.daemon;
  assert.equal(
    (
      await f.request(
        endpoint + "?runtime_id=" + ids.runtime,
        undefined,
        "GET",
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
        { "X-Agent-Chat": "", Origin: "https://attacker.invalid" },
      )
    ).status,
    403,
  );
});
test("independent scope rejects mixed Agent/chat inputs, forged users and a missing selected computer", async (t) => {
  const f = await setup(t);
  for (const extra of [
    { agent_id: ids.agent },
    { chat_session_id: ids.session },
    { group_id: ids.group },
  ])
    assert.equal(
      (
        await f.request("/app/runtime-files/query", {
          computer_id: ids.runtime,
          action: "roots",
          ...extra,
        })
      ).status,
      400,
    );
  assert.equal(
    (
      await f.op("/prepare", {
        agent_id: ids.agent,
        base_id: "home",
        path: "project",
      })
    ).status,
    400,
  );
  const c = await f.prepare();
  assert.equal((await f.grant(c, { user_id: ids.other })).status, 400);
  f.runtime.workspace_id = ids.other;
  assert.equal(
    (await f.op("/prepare", { base_id: "home", path: "project" })).status,
    403,
  );
});
test("runtime grant retries are idempotent and concurrent stale settings cannot widen access", async (t) => {
  const f = await setup(t);
  const a = await f.prepare(),
    b = await f.prepare();
  const request_id = randomUUID();
  const [one, two] = await Promise.all([
    f.grant(a, { request_id }),
    f.grant(b),
  ]);
  assert.deepEqual([one.status, two.status].sort(), [200, 409]);
  if (one.status === 200)
    assert.equal((await f.grant(a, { request_id })).status, 200);
  const registry = JSON.parse(await readFile(f.registry, "utf8"));
  assert.equal(registry.directory_audit.length, 1);
  assert.equal(registry.directory_audit[0].runtime, ids.runtime);
  assert(!("agent" in registry.directory_audit[0]));
});
test("independent whole-computer confirmation remains gated and does not grant the selected Agent any files", async (t) => {
  const f = await setup(t, { emptyRegistry: true, wholeComputer: true });
  const c = await f.prepare({ access_scope: "computer" });
  assert.equal((await f.grant(c, { computer_confirmed: false })).status, 400);
  assert.equal((await f.grant(c)).status, 200);
  const b = await f.roots();
  assert.equal(b.roots[0].access_scope, "computer");
  const read = await f.request("/app/runtime-files/query", {
    computer_id: ids.runtime,
    action: "preview",
    runtime_id: ids.runtime,
    binding_version: b.binding_version,
    root_id: b.roots[0].id,
    path: "project/README.md",
  });
  assert.equal(read.status, 200);
  assert.match((await read.json()).text, /Project notes/);
  const old = await f.request("/app/runtime-files/query", {
    ...f.scope,
    action: "roots",
  });
  assert.equal((await old.json()).roots.length, 0);
});
test("remote connector accepts a signed runtime subject with no Agent and rejects policy downgrade", async (t) => {
  const f = await setup(t, {}),
    token = "runtime-viewer-test-".repeat(4),
    server = createRuntimeFileAgent({
      id: ids.machine,
      token,
      roots: [{ id: "project", path: f.root }],
    });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  let strip = false,
    subject;
  const proxy = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks));
    subject = body.permit.subject;
    const r = await fetch(`http://127.0.0.1:${server.address().port}/query`, {
      method: "POST",
      headers: {
        authorization: req.headers.authorization,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const headers = Object.fromEntries(r.headers);
    if (strip) delete headers["x-files-viewer-scope"];
    res.writeHead(r.status, headers);
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
  t.after(async () => {
    proxy.closeAllConnections();
    await new Promise((r) => proxy.close(r));
  });
  Object.assign(f.config.hosts[0], {
    url: `http://127.0.0.1:${proxy.address().port}`,
    token,
  });
  await writeFile(f.registry, JSON.stringify(f.config));
  const c = await f.prepare({ catalog_root_id: "project" });
  assert.equal((await f.grant(c)).status, 200);
  const b = await f.roots();
  const r = await f.preview(b);
  assert.equal(r.status, 200);
  assert.match((await r.json()).text, /Project notes/);
  assert.equal(subject.runtime, ids.runtime);
  assert(!("agent" in subject));
  strip = true;
  const denied = await f.preview(b);
  assert.equal(denied.status, 409);
  assert(!(await denied.text()).includes("Project notes"));
});

test("revoking either legacy Agent access or account viewing preserves the other grant on a shared root", async (t) => {
  const f = await setup(t);
  async function agentGrant() {
    const r = await f.request(endpoint + "/prepare", {
      agent_id: ids.agent,
      base_id: "home",
      path: "project",
    });
    assert.equal(r.status, 200);
    const c = await r.json();
    const g = await f.request(endpoint + "/grant", {
      agent_id: ids.agent,
      candidate_id: c.candidate_id,
      revision: c.revision,
      request_id: randomUUID(),
      confirmed: true,
    });
    assert.equal(g.status, 200);
    return g.json();
  }
  await agentGrant();
  const c = await f.prepare();
  assert.equal((await f.grant(c)).status, 200);
  const first = await f.settings();
  const root = first.roots[0].id;
  const legacyRevoke = await f.request(endpoint + "/revoke", {
    agent_id: ids.agent,
    root_id: root,
    revision: first.revision,
    request_id: randomUUID(),
    confirmed: true,
  });
  assert.equal(legacyRevoke.status, 200);
  const b = await f.roots();
  assert.equal((await f.preview(b)).status, 200);
  await agentGrant();
  const fresh = await f.settings();
  assert.equal(
    (
      await f.op("/revoke", {
        root_id: root,
        revision: fresh.revision,
        request_id: randomUUID(),
        confirmed: true,
      })
    ).status,
    200,
  );
  assert.equal((await f.roots()).roots.length, 0);
  const legacy = await f.request("/app/runtime-files/query", {
    ...f.scope,
    action: "roots",
  });
  assert.equal((await legacy.json()).roots.length, 1);
});
