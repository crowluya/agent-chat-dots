import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, readFile, symlink } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { RuntimeFileEngine } from "../server/runtime-file-engine.mjs";
import { createRuntimeFileAgent } from "../server/runtime-file-agent.mjs";
import { protectedComputerPath } from "../server/file-access-policy.mjs";
import { filesFixture, ids } from "./helpers/files-fixture.mjs";
const endpoint = "/app/runtime-files/settings";
async function fixture(t) {
  const f = await filesFixture({ emptyRegistry: true, wholeComputer: true });
  t.after(() => f.close());
  f.settings = async () =>
    (await f.request(endpoint + "?agent_id=" + ids.agent)).json();
  f.op = (action, data) =>
    f.request(endpoint + action, { agent_id: ids.agent, ...data });
  f.prepare = async () => {
    const r = await f.op("/prepare", { access_scope: "computer" });
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  };
  f.grant = (c, extra = {}) =>
    f.op("/grant", {
      candidate_id: c.candidate_id,
      revision: c.revision,
      confirmed: true,
      computer_confirmed: true,
      request_id: randomUUID(),
      ...extra,
    });
  f.binding = async () =>
    (
      await f.request("/app/runtime-files/query", {
        ...f.scope,
        action: "roots",
      })
    ).json();
  f.query = (b, action, name) =>
    f.request("/app/runtime-files/query", {
      ...f.scope,
      action,
      runtime_id: ids.runtime,
      root_id: b.roots[0].id,
      binding_version: b.binding_version,
      path: name,
    });
  return f;
}
test("computer selection grants nothing until separate confirmation; real nested files work and revocation rejects old bindings", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.settings()).computer_available, true);
  const c = await f.prepare();
  assert.equal(c.access_scope, "computer");
  assert.equal((await f.binding()).roots.length, 0);
  assert.equal((await f.grant(c, { computer_confirmed: false })).status, 400);
  assert.equal((await f.binding()).roots.length, 0);
  const saved = await f.grant(c);
  assert.equal(saved.status, 200, await saved.clone().text());
  const settings = await saved.json();
  assert.equal(settings.roots[0].access_scope, "computer");
  const b = await f.binding();
  assert.equal(b.roots[0].access_scope, "computer");
  const listing = await f.query(b, "list", "");
  assert.equal(listing.status, 200);
  assert((await listing.json()).entries.some((e) => e.path === "project"));
  const preview = await f.query(b, "preview", "project/README.md");
  assert.equal(preview.status, 200);
  assert.match((await preview.json()).text, /Project notes/);
  assert.equal((await f.settings()).roots[0].id, settings.roots[0].id);
  const persisted = JSON.parse(await readFile(f.registry, "utf8"));
  assert.equal(persisted.hosts[0].roots[0].access_scope, "computer");
  assert.equal(persisted.directory_audit[0].access_scope, "computer");
  const revoked = await f.op("/revoke", {
    root_id: settings.roots[0].id,
    revision: settings.revision,
    confirmed: true,
    request_id: randomUUID(),
  });
  assert.equal(revoked.status, 200);
  assert.equal((await f.query(b, "preview", "project/README.md")).status, 403);
});
test("computer access retains both ownership checks and verified runtime machine; caller cannot choose another root", async (t) => {
  const f = await fixture(t);
  for (const extra of [
    { path: "project" },
    { base_id: "home" },
    { catalog_root_id: "project" },
  ])
    assert.equal(
      (await f.op("/prepare", { access_scope: "computer", ...extra })).status,
      400,
    );
  assert.equal(
    (await f.op("/prepare", { access_scope: "arbitrary" })).status,
    400,
  );
  f.control.localDaemon = false;
  assert.equal((await f.settings()).computer_available, false);
  assert.equal(
    (await f.op("/prepare", { access_scope: "computer" })).status,
    403,
  );
  f.control.localDaemon = {
    daemon_id: ids.other,
    workspaces: [{ id: ids.workspace }],
  };
  assert.equal(
    (await f.op("/prepare", { access_scope: "computer" })).status,
    403,
  );
  delete f.control.localDaemon;
  f.agent.owner_id = ids.other;
  assert.equal(
    (await f.op("/prepare", { access_scope: "computer" })).status,
    403,
  );
  f.agent.owner_id = ids.user;
  f.runtime.owner_id = ids.other;
  f.runtime.visibility = "public";
  assert.equal(
    (await f.op("/prepare", { access_scope: "computer" })).status,
    403,
  );
});
test("computer path filtering rejects real secret stores, system process paths, alias mounts and links while normal folders and hidden notes work", async (t) => {
  const f = await fixture(t);
  for (const file of [
    "Users/alice/.ssh/id_rsa",
    "Users/alice/Library/Keychains/login.keychain-db",
    "Users/alice/Library/Application Support/Browser/session",
    "etc/shadow",
    "private/var/temporary/token",
    "System/Volumes/Data/Users/alice/Library/Keychains/login.keychain-db",
    "project/.local/service/token.json",
    "codex-home/config.toml",
  ]) {
    await mkdir(path.dirname(path.join(f.dir, file)), { recursive: true });
    await writeFile(path.join(f.dir, file), "SECRET_FIXTURE");
  }
  await mkdir(path.join(f.dir, "Volumes/Work/Notes"), { recursive: true });
  await writeFile(
    path.join(f.dir, "Volumes/Work/Notes/hello.md"),
    "# External notes",
  );
  await writeFile(
    path.join(f.dir, "project/.notes.md"),
    "hidden personal notes",
  );
  await symlink(f.root, path.join(f.dir, "alias"));
  const c = await f.prepare();
  assert.equal((await f.grant(c)).status, 200);
  const b = await f.binding();
  for (const name of [
    "Users/alice/.ssh/id_rsa",
    "Users/alice/Library/Keychains/login.keychain-db",
    "Users/alice/Library/Application Support/Browser/session",
    "etc/shadow",
    "private/var/temporary/token",
    "System/Volumes/Data/Users/alice/Library/Keychains/login.keychain-db",
    "project/.local/service/token.json",
    "codex-home/config.toml",
    "../escape",
    "alias/README.md",
  ]) {
    const r = await f.query(b, "preview", name);
    assert.equal(r.status, name === "../escape" ? 400 : 403, name);
    assert(!(await r.text()).includes("SECRET_FIXTURE"));
  }
  const dirs = await f.query(b, "list", "Users/alice/Library");
  assert.equal(dirs.status, 200);
  assert.equal((await dirs.json()).entries.length, 0);
  const privateDir = await f.query(b, "list", "private");
  assert.equal(privateDir.status, 200);
  assert(!(await privateDir.json()).entries.some((e) => e.name === "var"));
  const external = await f.query(b, "preview", "Volumes/Work/Notes/hello.md");
  assert.equal(external.status, 200);
  assert.equal((await external.json()).text, "# External notes");
  assert.equal((await f.query(b, "preview", "project/.notes.md")).status, 200);
});
test("filesystem root containment accepts direct children and still requires explicitly configured computer scope", async () => {
  const engine = new RuntimeFileEngine([
    { id: "disk", path: "/", access_scope: "computer" },
  ]);
  const child = await engine.resolve(
    "disk",
    process.platform === "darwin" ? "Users" : "usr",
  );
  assert(child.path.startsWith("/"));
  const root = await engine.query({
    action: "list",
    root_id: "disk",
    path: "",
  });
  assert(root.entries.length > 0);
  assert(
    !root.entries.some((e) => ["dev", "proc", "sys", "tmp"].includes(e.name)),
  );
  await assert.rejects(
    new RuntimeFileEngine([{ id: "old", path: "/" }]).query({
      action: "list",
      root_id: "old",
    }),
    (e) => e.status === 403,
  );
});
test("whole-computer sensitive path policy covers macOS aliases and Linux credentials without rejecting document paths", () => {
  for (const name of [
    "/proc/1/environ",
    "/dev/mem",
    "/private/etc/ssh/ssh_host_key",
    "/etc/ssl/private/key",
    "/Users/a/Library/Safari/History.db",
    "/System/Volumes/Data/Library/Keychains/System.keychain",
    "/home/a/.mozilla/places.sqlite",
  ])
    assert(protectedComputerPath(name), name);
  for (const name of [
    "/",
    "/Users/a/Documents/plan.md",
    "/Volumes/Disk/project/src/main.ts",
    "/home/a/Projects/notes.md",
  ])
    assert(!protectedComputerPath(name), name);
});
test("a real connector enforces registered computer scope and downgrade policy headers; project-only connectors cannot be broadened", async (t) => {
  const f = await fixture(t),
    token = "whole-computer-test-token-".repeat(3);
  const server = createRuntimeFileAgent({
    id: ids.machine,
    token,
    roots: [{ id: "disk", path: f.dir, access_scope: "computer" }],
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  const target = `http://127.0.0.1:${server.address().port}`;
  let stripPolicy = false,
    stripCapability = false;
  const proxy = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const request = JSON.parse(Buffer.concat(chunks));
    const upstream = await fetch(target + "/query", {
      method: "POST",
      headers: {
        authorization: req.headers.authorization,
        "content-type": "application/json",
      },
      body: JSON.stringify(request),
    });
    const value = await upstream.json();
    if (stripCapability && request.action === "capabilities")
      delete value.computer_browsing;
    res.writeHead(upstream.status, {
      "Content-Type": "application/json",
      ...(upstream.headers.has("x-files-root-identity")
        ? {
            "X-Files-Root-Identity": upstream.headers.get(
              "x-files-root-identity",
            ),
          }
        : {}),
      ...(!stripPolicy && upstream.headers.has("x-files-computer-read-policy")
        ? { "X-Files-Computer-Read-Policy": "v1" }
        : {}),
    });
    res.end(JSON.stringify(value));
  });
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
  t.after(async () => {
    proxy.closeAllConnections();
    await new Promise((r) => proxy.close(r));
  });
  f.config.hosts = [
    {
      id: ids.machine,
      label: "Remote computer",
      daemon_id: ids.daemon,
      workspace_id: ids.workspace,
      user_ids: [ids.user],
      url: `http://127.0.0.1:${proxy.address().port}`,
      token,
      roots: [
        {
          id: "disk",
          label: "Whole computer",
          access_scope: "computer",
          agent_ids: [],
        },
      ],
    },
  ];
  await writeFile(f.registry, JSON.stringify(f.config));
  const s = await f.settings();
  assert.equal(s.mode, "catalog");
  assert.equal(s.computer_available, true);
  stripCapability = true;
  assert.equal(
    (await f.op("/prepare", { access_scope: "computer" })).status,
    409,
  );
  stripCapability = false;
  const c = await f.prepare();
  assert.equal((await f.grant(c, { computer_confirmed: false })).status, 400);
  assert.equal((await f.grant(c)).status, 200);
  const b = await f.binding();
  const r = await f.query(b, "preview", "project/README.md");
  assert.equal(r.status, 200);
  assert.match((await r.json()).text, /Project notes/);
  stripPolicy = true;
  const denied = await f.query(b, "preview", "project/README.md");
  assert.equal(denied.status, 409);
  assert(!(await denied.text()).includes("Project notes"));
  const other = new RuntimeFileEngine([{ id: "project", path: f.root }]);
  await assert.rejects(
    other.query({
      action: "list",
      root_id: "project",
      access_scope: "computer",
    }),
    (e) => e.status === 409,
  );
});
