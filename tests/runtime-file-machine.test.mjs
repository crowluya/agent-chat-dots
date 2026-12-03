import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, chmod, rm, symlink } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { localFilesMachine } from "../server/runtime-file-machine.mjs";
const daemon = "88888888-8888-4888-8888-888888888888";
async function setup(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "machine-context-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cli = path.join(dir, "multica");
  await writeFile(
    cli,
    `#!/bin/sh\n[ "$*" = "daemon status --output json" ] || exit 9\n[ "$MULTICA_DAEMON_PORT" = "19514" ] || exit 7\nprintf '%s\\n' '{"status":"running","pid":123,"daemon_id":"${daemon}","workspaces":[]}'\n`,
    { mode: 0o700 },
  );
  const file = path.join(dir, "runtime-machine.json"),
    config = { version: 1, daemon_id: daemon, health_port: 19514 };
  const env = { PATH: process.env.PATH, HOME: dir, APP_FILES_MULTICA_CLI: cli };
  const save = async (value = config) => {
    await writeFile(file, JSON.stringify(value), { mode: 0o600 });
    await chmod(file, 0o600);
  };
  return {
    dir,
    file,
    config,
    env,
    save,
    probe: (extra = {}) =>
      localFilesMachine({ configPath: file, env, cwd: dir, ...extra }),
  };
}
test("service with no task context restores only its pinned daemon health port; missing configuration reproduces unavailable connection", async (t) => {
  const f = await setup(t);
  assert.equal(await f.probe(), null);
  await f.save();
  const v = await f.probe();
  assert.equal(v.daemon_id, daemon);
  assert.equal(f.env.MULTICA_DAEMON_PORT, undefined);
  assert.equal(f.env.MULTICA_TOKEN, undefined);
});
test("machine proof rejects invalid configuration and a responding daemon with a different identity", async (t) => {
  const f = await setup(t);
  for (const value of [
    { ...f.config, health_port: 0 },
    { ...f.config, health_port: 65536 },
    { ...f.config, health_port: "19514" },
    { ...f.config, version: 2 },
    { ...f.config, daemon_id: "99999999-9999-4999-8999-999999999999" },
  ]) {
    await f.save(value);
    assert.equal(await f.probe(), null);
  }
  await writeFile(f.file, "{broken");
  assert.equal(await f.probe(), null);
});
test("machine proof never redirects a daemon-injected task port to a persisted different port", async (t) => {
  const f = await setup(t);
  await f.save();
  assert.equal(
    await f.probe({ env: { ...f.env, MULTICA_DAEMON_PORT: "19515" } }),
    null,
  );
  assert.equal(
    (await f.probe({ env: { ...f.env, MULTICA_DAEMON_PORT: "19514" } }))
      .daemon_id,
    daemon,
  );
});
test("machine configuration is bounded, owner-controlled and rejects symlinks or group-writable records", async (t) => {
  const f = await setup(t);
  await f.save();
  await chmod(f.file, 0o666);
  assert.equal(await f.probe(), null);
  await chmod(f.file, 0o600);
  const alias = path.join(f.dir, "alias.json");
  await symlink(f.file, alias);
  assert.equal(await f.probe({ configPath: alias }), null);
  await writeFile(f.file, " ".repeat(8193));
  assert.equal(await f.probe(), null);
});
