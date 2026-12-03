import test from "node:test";
import assert from "node:assert/strict";
import { unlink } from "node:fs/promises";
import { filesFixture, ids } from "./helpers/files-fixture.mjs";

test("v0.7 runtime list resolves a machine without using the nonexistent runtime detail endpoint", async (t) => {
  const f = await filesFixture();
  t.after(() => f.close());
  const roots = () =>
    f.request("/app/runtime-files/query", { ...f.scope, action: "roots" });
  assert.equal((await roots()).status, 200);
  assert(f.calls.some((c) => c.p === "/api/runtimes"));
  assert(!f.calls.some((c) => c.p === `/api/runtimes/${ids.runtime}`));
  await unlink(f.registry);
  const absent = await roots();
  assert.equal(absent.status, 200);
  const data = await absent.json();
  assert.equal(data.configured, false);
  assert.equal(data.machine, "文件验证电脑");
  assert.deepEqual(data.roots, []);
});
test("runtime list governance visibility does not grant access to another owner's private machine", async (t) => {
  const f = await filesFixture();
  t.after(() => f.close());
  const roots = () =>
    f.request("/app/runtime-files/query", { ...f.scope, action: "roots" });
  f.runtime.owner_id = ids.other;
  assert.equal((await roots()).status, 403);
  f.runtime.shared_with = [ids.user];
  assert.equal((await roots()).status, 200);
  f.runtime.shared_with = [];
  f.runtime.visibility = "public";
  assert.equal((await roots()).status, 200);
  f.runtime.workspace_id = ids.other;
  assert.equal((await roots()).status, 403);
  f.runtime.workspace_id = ids.workspace;
  f.runtime.owner_id = null;
  assert.equal((await roots()).status, 403);
  f.control.runtimeRows = [];
  assert.equal((await roots()).status, 403);
});
test("malformed runtime responses produce a file read error without uncertain message-send guidance", async (t) => {
  const f = await filesFixture();
  t.after(() => f.close());
  f.control.runtimeRows = { unexpected: true };
  const r = await f.request("/app/runtime-files/query", {
    ...f.scope,
    action: "roots",
  });
  assert.equal(r.status, 502);
  const data = await r.json();
  assert.match(data.error, /文件服务/);
  assert(!data.error.includes("发送"));
});
