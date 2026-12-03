import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { writeFile } from "node:fs/promises";
import { filesFixture, ids } from "./helpers/files-fixture.mjs";

test("file queries enforce login, workspace, current group member and explicit user grants", async (t) => {
  const f = await filesFixture();
  t.after(() => f.close());
  const endpoint = "/app/runtime-files/query";
  assert.equal(
    (
      await f.request(endpoint, { ...f.scope, action: "roots" }, "POST", {
        Cookie: "",
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await f.request(endpoint, { ...f.scope, action: "roots" }, "POST", {
        "X-Workspace-ID": ids.other,
      })
    ).status,
    403,
  );
  const good = await f.request(endpoint, {
    group_id: ids.group,
    agent_id: ids.agent,
    action: "roots",
  });
  assert.equal(good.status, 200);
  assert.equal(
    (
      await f.request(endpoint, {
        group_id: ids.group,
        agent_id: ids.other,
        action: "roots",
      })
    ).status,
    403,
  );
  assert.equal((await f.request(endpoint, [], "POST")).status, 400);
  f.config.hosts[0].user_ids = [];
  await writeFile(f.registry, JSON.stringify(f.config));
  const denied = await f.request(endpoint, { ...f.scope, action: "roots" });
  const data = await denied.json();
  assert.equal(data.configured, false);
  assert.deepEqual(data.roots, []);
});
test("revocation while a remote preview is in flight rejects the result before any source content is returned", async (t) => {
  const f = await filesFixture();
  t.after(() => f.close());
  let arrive, release;
  const reached = new Promise((r) => {
    arrive = r;
  });
  const resume = new Promise((r) => {
    release = r;
  });
  const remote = createServer(async (req, res) => {
    for await (const chunk of req) {
      /* Drain the signed fixture request. */
    }
    arrive();
    await resume;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ text: "REVOKED_FIXTURE_CONTENT" }));
  });
  await new Promise((r) => remote.listen(0, "127.0.0.1", r));
  t.after(async () => {
    release();
    remote.closeAllConnections();
    await new Promise((r) => remote.close(r));
  });
  f.config.hosts[0].url = `http://127.0.0.1:${remote.address().port}`;
  f.config.hosts[0].token = "review-fixture-only-secret-".repeat(3);
  await writeFile(f.registry, JSON.stringify(f.config));
  const endpoint = "/app/runtime-files/query";
  const binding = await (
    await f.request(endpoint, { ...f.scope, action: "roots" })
  ).json();
  const pending = f.request(endpoint, {
    ...f.scope,
    action: "preview",
    root_id: "project",
    path: "README.md",
    runtime_id: ids.runtime,
    binding_version: binding.binding_version,
  });
  await reached;
  f.config.hosts[0].user_ids = [];
  await writeFile(f.registry, JSON.stringify(f.config));
  release();
  const result = await pending;
  assert.equal(result.status, 409);
  assert(
    !JSON.stringify(await result.json()).includes("REVOKED_FIXTURE_CONTENT"),
  );
});
