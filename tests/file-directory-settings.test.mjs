import test from "node:test";
import assert from "node:assert/strict";
import {
  readFile,
  writeFile,
  mkdir,
  rename,
  symlink,
  stat,
} from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { filesFixture, ids } from "./helpers/files-fixture.mjs";
import { createRuntimeFileAgent } from "../server/runtime-file-agent.mjs";
const endpoint = "/app/runtime-files/settings";
async function setup(t, options = { emptyRegistry: true }) {
  const f = await filesFixture(options);
  t.after(() => f.close());
  f.settings = async () => {
    const r = await f.request(`${endpoint}?agent_id=${ids.agent}`);
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  };
  f.operation = (action, data) =>
    f.request(endpoint + action, { agent_id: ids.agent, ...data });
  f.prepare = async (data = { base_id: "home", path: "project" }) => {
    const r = await f.operation("/prepare", data);
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  };
  f.grant = (c) =>
    f.operation("/grant", {
      candidate_id: c.candidate_id,
      revision: c.revision,
      confirmed: true,
      request_id: randomUUID(),
    });
  f.roots = async () => {
    const r = await f.request("/app/runtime-files/query", {
      ...f.scope,
      action: "roots",
    });
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  };
  return f;
}
test("owner chooses and confirms a real directory; grant persists and source reads work; revoke immediately blocks old bindings", async (t) => {
  const f = await setup(t),
    first = await f.settings();
  await mkdir(path.join(f.root, ".local/service"), { recursive: true });
  await writeFile(
    path.join(f.root, ".local/service/provider.json"),
    "PRIVATE_CREDENTIAL_FIXTURE",
  );
  assert.equal(first.mode, "local");
  assert.equal(first.can_manage, true);
  assert.equal(first.roots.length, 0);
  const browse = await f.operation("/browse", { base_id: "home", path: "" });
  assert.equal(browse.status, 200);
  const entries = (await browse.json()).entries;
  assert(entries.some((e) => e.name === "project"));
  assert(entries.every((e) => e.kind === "directory"));
  const c = await f.prepare();
  assert.equal(
    c.display_path,
    await import("node:fs/promises").then((fs) => fs.realpath(f.root)),
  );
  assert.equal(
    (await f.roots()).roots.length,
    0,
    "selection alone must not grant access",
  );
  const unconfirmed = await f.operation("/grant", {
    candidate_id: c.candidate_id,
    revision: c.revision,
    confirmed: false,
    request_id: randomUUID(),
  });
  assert.equal(unconfirmed.status, 400);
  const granted = await f.grant(c);
  assert.equal(granted.status, 200, await granted.clone().text());
  const settings = await granted.json();
  assert.equal(settings.roots.length, 1);
  const binding = await f.roots();
  assert.equal(binding.roots.length, 1);
  const payload = {
    ...f.scope,
    action: "preview",
    root_id: binding.roots[0].id,
    runtime_id: binding.runtime_id,
    binding_version: binding.binding_version,
    path: "README.md",
  };
  const content = await f.request("/app/runtime-files/query", payload);
  assert.equal(content.status, 200);
  assert.match((await content.json()).text, /Project notes/);
  const credential = await f.request("/app/runtime-files/query", {
    ...payload,
    path: ".local/service/provider.json",
  });
  assert.equal(credential.status, 403);
  assert(
    !JSON.stringify(await credential.json()).includes(
      "PRIVATE_CREDENTIAL_FIXTURE",
    ),
  );
  assert.equal((await stat(f.registry)).mode & 0o777, 0o600);
  const revoke = await f.operation("/revoke", {
    root_id: settings.roots[0].id,
    revision: settings.revision,
    confirmed: true,
    request_id: randomUUID(),
  });
  assert.equal(revoke.status, 200);
  assert.deepEqual((await revoke.json()).roots, []);
  assert.equal(
    (await f.request("/app/runtime-files/query", payload)).status,
    403,
  );
  const config = JSON.parse(await readFile(f.registry, "utf8"));
  assert.equal(config.directory_audit.length, 2);
  assert.deepEqual(
    config.directory_audit.map((x) => x.action),
    ["grant", "revoke"],
  );
  assert(!JSON.stringify(config.directory_audit).includes(f.root));
});
test("grants require both current owners, local daemon proof and the current workspace; APIs reject forged subjects", async (t) => {
  const f = await setup(t),
    before = await readFile(f.registry, "utf8");
  f.agent.owner_id = ids.other;
  assert.equal((await f.settings()).can_manage, false);
  assert.equal(
    (await f.operation("/browse", { base_id: "home", path: "" })).status,
    403,
  );
  f.agent.owner_id = ids.user;
  f.runtime.owner_id = ids.other;
  assert.equal(
    (await f.operation("/prepare", { base_id: "home", path: "project" }))
      .status,
    403,
  );
  f.runtime.owner_id = ids.user;
  f.control.localDaemon = {
    daemon_id: ids.other,
    workspaces: [{ id: ids.workspace }],
  };
  assert.equal((await f.settings()).mode, "unavailable");
  assert.equal(
    (await f.operation("/browse", { base_id: "home", path: "" })).status,
    403,
  );
  f.control.localDaemon = { daemon_id: ids.daemon, workspaces: [] };
  assert.equal((await f.settings()).mode, "unavailable");
  f.control.localDaemon = undefined;
  const c = await f.prepare();
  assert.equal(
    (
      await f.operation("/grant", {
        user_id: ids.other,
        candidate_id: c.candidate_id,
        revision: c.revision,
        confirmed: true,
        request_id: randomUUID(),
      })
    ).status,
    400,
  );
  const body = {
    agent_id: ids.agent,
    candidate_id: c.candidate_id,
    revision: c.revision,
    confirmed: true,
    request_id: randomUUID(),
  };
  assert.equal(
    (await f.request(endpoint + "/grant", body, "POST", { "X-Agent-Chat": "" }))
      .status,
    403,
  );
  assert.equal(
    (
      await f.request(endpoint + "/grant", body, "POST", {
        Origin: "https://other.invalid",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.request(`${endpoint}?agent_id=${ids.agent}`, undefined, "GET", {
        "X-Workspace-ID": ids.other,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.request(`${endpoint}?agent_id=${ids.agent}`, undefined, "GET", {
        Cookie: "",
      })
    ).status,
    401,
  );
  assert.equal(await readFile(f.registry, "utf8"), before);
});
test("picker cannot authorize its entire base, credential folders, symlinks, files, absolute or traversing paths", async (t) => {
  const f = await setup(t);
  await mkdir(path.join(f.dir, "Library"));
  await mkdir(path.join(f.dir, ".ssh"));
  await symlink(f.root, path.join(f.dir, "link"));
  for (const value of [
    "",
    "../project",
    "/etc",
    "C:/Windows",
    "project/.git",
    "Library",
    ".ssh",
    "link",
    "project/README.md",
  ]) {
    const r = await f.operation("/prepare", { base_id: "home", path: value });
    assert([400, 403].includes(r.status), `${value}: ${r.status}`);
  }
  const r = await f.operation("/browse", { base_id: "home", path: "" });
  const result = await r.json();
  assert(
    !result.entries.some((e) => ["link", "Library", ".ssh"].includes(e.name)),
  );
  assert.equal((await f.roots()).roots.length, 0);
});
test("directory identity is pinned across preparation, commit and future process instances", async (t) => {
  const f = await setup(t),
    c = await f.prepare();
  await rename(f.root, f.root + "-old");
  await mkdir(f.root);
  assert.equal((await f.grant(c)).status, 409);
  assert.equal((await f.roots()).roots.length, 0);
  const fresh = await f.prepare();
  const r = await f.grant(fresh);
  assert.equal(r.status, 200);
  const binding = await f.roots();
  await rename(f.root, f.root + "-replacement");
  await mkdir(f.root);
  const read = await f.request("/app/runtime-files/query", {
    ...f.scope,
    action: "list",
    runtime_id: ids.runtime,
    binding_version: binding.binding_version,
    root_id: binding.roots[0].id,
    path: "",
  });
  assert.equal(read.status, 409);
});
test("concurrent commits cannot overwrite each other; retries use a persisted idempotency record", async (t) => {
  const f = await setup(t),
    one = await f.prepare(),
    two = await f.prepare();
  const request_id = randomUUID(),
    payload = {
      candidate_id: one.candidate_id,
      revision: one.revision,
      confirmed: true,
      request_id,
    };
  const [a, b] = await Promise.all([
    f.operation("/grant", payload),
    f.grant(two),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  if (a.status === 200) {
    const retry = await f.operation("/grant", payload);
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).roots.length, 1);
    assert.equal(
      (
        await f.operation("/grant", {
          ...payload,
          candidate_id: two.candidate_id,
        })
      ).status,
      409,
    );
  }
  const persisted = JSON.parse(await readFile(f.registry, "utf8"));
  assert.equal(persisted.directory_audit.length, 1);
  assert.equal(persisted.hosts[0].roots[0].ui_grants[0].user_id, ids.user);
});
test("runtime/Agent ownership or binding changes invalidate prepared grants and existing UI grants", async (t) => {
  const f = await setup(t),
    c = await f.prepare();
  f.runtime.daemon_id = ids.other;
  assert.equal((await f.grant(c)).status, 409);
  f.runtime.daemon_id = ids.daemon;
  const next = await f.prepare();
  const saved = await f.grant(next);
  assert.equal(saved.status, 200);
  f.agent.owner_id = ids.other;
  assert.equal((await f.roots()).roots.length, 0);
  f.agent.owner_id = ids.user;
  f.runtime.owner_id = ids.other;
  f.runtime.visibility = "public";
  assert.equal((await f.roots()).roots.length, 0);
});
test("revoking a manual shared root only disables this account/Agent pair and preserves other grants", async (t) => {
  const f = await setup(t, {});
  f.config.hosts[0].roots[0].agent_ids.push(ids.other);
  f.config.hosts[0].roots[0].user_ids = [ids.user, ids.other];
  await writeFile(f.registry, JSON.stringify(f.config));
  const s = await f.settings();
  assert.equal(s.roots.length, 1);
  const r = await f.operation("/revoke", {
    root_id: "project",
    revision: s.revision,
    confirmed: true,
    request_id: randomUUID(),
  });
  assert.equal(r.status, 200);
  const registry = JSON.parse(await readFile(f.registry, "utf8")),
    root = registry.hosts[0].roots[0];
  assert.deepEqual(root.agent_ids, [ids.agent, ids.other]);
  assert.deepEqual(root.user_ids, [ids.user, ids.other]);
  assert.deepEqual(root.denied_grants, [
    { user_id: ids.user, agent_id: ids.agent },
  ]);
  assert.equal((await f.roots()).roots.length, 0);
});
test("remote owner chooses only a connector-registered catalog; identity-aware connector supports grant/read/revoke", async (t) => {
  const f = await setup(t, {}),
    token = "fixture-directory-settings-token-".repeat(3);
  const server = createRuntimeFileAgent({
    id: ids.machine,
    token,
    roots: [{ id: "project", path: f.root }],
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  Object.assign(f.config.hosts[0], {
    url: `http://127.0.0.1:${server.address().port}`,
    token,
  });
  f.config.hosts[0].roots[0].agent_ids = [];
  await writeFile(f.registry, JSON.stringify(f.config));
  const s = await f.settings();
  assert.equal(s.mode, "catalog");
  assert.deepEqual(s.bases, []);
  assert.equal(
    (await f.operation("/browse", { base_id: "home", path: "" })).status,
    403,
  );
  assert.equal(
    (await f.operation("/prepare", { catalog_root_id: "forged" })).status,
    403,
  );
  const c = await f.prepare({ catalog_root_id: "project" });
  const saved = await f.grant(c);
  assert.equal(saved.status, 200, await saved.clone().text());
  const binding = await f.roots();
  const r = await f.request("/app/runtime-files/query", {
    ...f.scope,
    action: "preview",
    runtime_id: ids.runtime,
    binding_version: binding.binding_version,
    root_id: "project",
    path: "README.md",
  });
  assert.equal(r.status, 200);
  assert.match((await r.json()).text, /Project notes/);
  // A connector rollback must not silently lose the persisted identity check.
  const target = `http://127.0.0.1:${server.address().port}`;
  const legacy = createServer(async (req, res) => {
    const chunks = [];
    for await (const b of req) chunks.push(b);
    const upstream = await fetch(target + "/query", {
      method: "POST",
      headers: {
        authorization: req.headers.authorization,
        "content-type": "application/json",
      },
      body: Buffer.concat(chunks),
    });
    res.writeHead(upstream.status, { "Content-Type": "application/json" });
    res.end(Buffer.from(await upstream.arrayBuffer()));
  });
  await new Promise((resolve) => legacy.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    legacy.closeAllConnections();
    await new Promise((resolve) => legacy.close(resolve));
  });
  const current = JSON.parse(await readFile(f.registry, "utf8"));
  current.hosts[0].url = `http://127.0.0.1:${legacy.address().port}`;
  await writeFile(f.registry, JSON.stringify(current));
  const latest = await f.roots();
  const denied = await f.request("/app/runtime-files/query", {
    ...f.scope,
    action: "preview",
    runtime_id: ids.runtime,
    binding_version: latest.binding_version,
    root_id: "project",
    path: "README.md",
  });
  assert.equal(denied.status, 409);
  assert(!JSON.stringify(await denied.json()).includes("Project notes"));
});
test("legacy remote connectors cannot grant new UI folders without identity capabilities", async (t) => {
  const f = await setup(t, {}),
    legacy = createServer(async (req, res) => {
      for await (const b of req) {
      }
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unsupported action" }));
    });
  await new Promise((r) => legacy.listen(0, "127.0.0.1", r));
  t.after(async () => {
    legacy.closeAllConnections();
    await new Promise((r) => legacy.close(r));
  });
  Object.assign(f.config.hosts[0], {
    url: `http://127.0.0.1:${legacy.address().port}`,
    token: "old-connector-token-".repeat(4),
  });
  f.config.hosts[0].roots[0].agent_ids = [];
  await writeFile(f.registry, JSON.stringify(f.config));
  const before = await readFile(f.registry, "utf8");
  const result = await f.operation("/prepare", { catalog_root_id: "project" });
  assert.equal(result.status, 409);
  assert.equal(await readFile(f.registry, "utf8"), before);
});
