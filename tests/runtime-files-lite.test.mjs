import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, symlink, rename, open } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { filesFixture, ids } from "./helpers/files-fixture.mjs";
import { createRuntimeFileAgent } from "../server/runtime-file-agent.mjs";
import {
  signFileRequest,
  verifyFileRequest,
} from "../server/runtime-files.mjs";
import {
  RuntimeFileEngine,
  relativeFile,
} from "../server/runtime-file-engine.mjs";

async function setup(t) {
  const f = await filesFixture();
  t.after(() => f.close());
  const rootsResponse = await f.request("/app/runtime-files/query", {
    ...f.scope,
    action: "roots",
  });
  assert.equal(rootsResponse.status, 200, await rootsResponse.clone().text());
  const binding = await rootsResponse.json();
  const request = (data) =>
    f.request("/app/runtime-files/query", {
      ...f.scope,
      runtime_id: binding.runtime_id,
      binding_version: binding.binding_version,
      root_id: "project",
      ...data,
    });
  const query = async (data) => {
    const r = await request(data);
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  };
  return { ...f, requestFile: request, query, binding };
}
test("real directory tree pages nested folders without dropping entries, previews Markdown and invalidates changed pages", async (t) => {
  const f = await setup(t);
  assert(
    !JSON.stringify(f.binding).includes(f.root),
    "absolute paths must stay on the server",
  );
  const first = await f.query({ action: "list", path: "many" });
  assert.equal(first.entries.length, 200);
  assert.equal(first.total, 205);
  assert.equal(first.next_offset, 200);
  const second = await f.query({
    action: "list",
    path: "many",
    offset: first.next_offset,
    version: first.version,
  });
  assert.equal(second.entries.length, 5);
  assert.equal(second.next_offset, null);
  assert.equal(second.entries[4].name, "item-204.md");
  const md = await f.query({ action: "preview", path: "README.md" });
  assert.equal(md.kind, "markdown");
  assert.match(md.text, /Project notes/);
  const code = await f.query({ action: "preview", path: "src/app.ts" });
  assert.equal(code.kind, "text");
  assert.match(code.text, /value = 3/);
  await writeFile(path.join(f.root, "many/new.md"), "new");
  assert.equal(
    (
      await f.requestFile({
        action: "list",
        path: "many",
        offset: 200,
        version: first.version,
      })
    ).status,
    409,
  );
  assert.equal((await f.query({ action: "list", path: "many" })).total, 206);
});
test("text previews are bounded and distinguish empty, binary, non-UTF8 and changed files", async (t) => {
  const f = await setup(t);
  assert.equal(
    (await f.query({ action: "preview", path: "empty.txt" })).text,
    "",
  );
  const large = await open(path.join(f.root, "large.txt"), "w");
  await large.truncate(1024 ** 3);
  await large.close();
  const big = await f.query({ action: "preview", path: "large.txt" });
  assert.equal(big.text, undefined);
  assert.match(big.unsupported, /2 MiB/);
  await writeFile(path.join(f.root, "binary.bin"), Buffer.from([0, 1, 2]));
  assert.match(
    (await f.query({ action: "preview", path: "binary.bin" })).unsupported,
    /UTF-8/,
  );
  await writeFile(
    path.join(f.root, "legacy.txt"),
    Buffer.from([255, 254, 253]),
  );
  assert.equal(
    (await f.query({ action: "preview", path: "legacy.txt" })).text,
    undefined,
  );
  const before = await f.query({ action: "preview", path: "src/app.ts" });
  await writeFile(path.join(f.root, "src/app.ts"), "changed");
  assert.equal(
    (
      await f.requestFile({
        action: "preview",
        path: "src/app.ts",
        version: before.version,
      })
    ).status,
    409,
  );
});
test("source operations reject traversal, symlinks, FIFO and Git escape paths without launching Git", async (t) => {
  const f = await setup(t);
  await writeFile(path.join(f.dir, "outside.txt"), "private fixture");
  await symlink(path.join(f.dir, "outside.txt"), path.join(f.root, "escape"));
  await symlink(f.dir, path.join(f.root, "linked-folder"));
  execFileSync("mkfifo", [path.join(f.root, "pipe")]);
  const entries = (await f.query({ action: "list", path: "" })).entries;
  assert.equal(entries.find((e) => e.name === "escape").kind, "link");
  assert.equal(entries.find((e) => e.name === "pipe").kind, "special");
  for (const p of [
    "../outside.txt",
    "/etc/passwd",
    "C:/Windows",
    "\\\\host\\share",
    "file:stream",
    ".git/config",
    ".env",
    "src/../../outside.txt",
    "escape",
    "linked-folder/outside.txt",
    "pipe",
  ]) {
    const r = await f.requestFile({ action: "preview", path: p });
    assert([400, 403, 415].includes(r.status), `${p}: ${r.status}`);
    assert(!JSON.stringify(await r.json()).includes("private fixture"));
  }
  for (const action of [
    "git-status",
    "git-diff",
    "content",
    "upload",
    "delete",
    "edit",
    "shell",
  ])
    assert.equal((await f.requestFile({ action })).status, 400);
  assert.equal((await f.request("/app/runtime-files/content")).status, 404);
  assert.equal(
    (await f.request("/app/runtime-files/query", undefined, "GET")).status,
    405,
  );
});
test("every read reauthorizes user/Agent roots, workspace, machine and root identity", async (t) => {
  const f = await setup(t);
  assert.equal(
    (await f.requestFile({ action: "list", root_id: "other" })).status,
    403,
  );
  assert.equal(
    (await f.requestFile({ action: "list", runtime_id: ids.other })).status,
    409,
  );
  f.config.hosts[0].roots[0].agent_ids = [];
  await writeFile(f.registry, JSON.stringify(f.config));
  assert.equal(
    (await f.requestFile({ action: "preview", path: "README.md" })).status,
    403,
  );
  f.config.hosts[0].roots[0].agent_ids = [ids.agent];
  f.config.hosts[0].id = "replacement-machine";
  await writeFile(f.registry, JSON.stringify(f.config));
  assert.equal((await f.requestFile({ action: "list" })).status, 409);
  const engine = new RuntimeFileEngine([{ id: "project", path: f.root }]);
  await engine.query({ action: "list", root_id: "project" });
  await rename(f.root, f.root + "-old");
  await mkdir(f.root);
  await assert.rejects(engine.query({ action: "list", root_id: "project" }), {
    status: 409,
  });
});
test("remote connector checks audience, full request and operation; never falls back to a local directory", async (t) => {
  const f = await setup(t),
    token = "fixture-only-token-".repeat(4);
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
  const url = `http://127.0.0.1:${server.address().port}`;
  const data = { action: "preview", root_id: "project", path: "README.md" };
  const subject = {
    user: ids.user,
    workspace: ids.workspace,
    agent: ids.agent,
    binding: "fixture-revision",
  };
  const permit = signFileRequest(token, ids.machine, subject, data);
  assert(verifyFileRequest(token, ids.machine, data, permit));
  assert(!verifyFileRequest(token, "wrong-machine", data, permit));
  assert(
    !verifyFileRequest(
      token,
      ids.machine,
      { ...data, path: "src/app.ts" },
      permit,
    ),
  );
  const denied = await fetch(url + "/query", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...data, path: "src/app.ts", permit }),
  });
  assert.equal(denied.status, 403);
  f.config.hosts[0].url = url;
  f.config.hosts[0].token = token;
  await writeFile(f.registry, JSON.stringify(f.config));
  const roots = await (
    await f.request("/app/runtime-files/query", { ...f.scope, action: "roots" })
  ).json();
  const remote = (body) =>
    f.request("/app/runtime-files/query", {
      ...f.scope,
      runtime_id: ids.runtime,
      binding_version: roots.binding_version,
      ...data,
      ...body,
    });
  const good = await remote({});
  assert.equal(good.status, 200);
  assert.match((await good.json()).text, /Project notes/);
  f.config.hosts[0].url = "http://example.invalid";
  await writeFile(f.registry, JSON.stringify(f.config));
  const newRoots = await (
    await f.request("/app/runtime-files/query", { ...f.scope, action: "roots" })
  ).json();
  assert.equal(
    (await remote({ binding_version: newRoots.binding_version })).status,
    503,
  );
});
