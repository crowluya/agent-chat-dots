import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, chmod, symlink, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { AuthSessions } from "../server/auth-sessions.mjs";
const id = "a".repeat(64),
  generation = "b".repeat(32);
const record = () => ({
  id,
  connectionId: "native",
  generation,
  token: "secret-user-credential",
  authKind: "session",
  user: { id: "member", name: "Member", email: "private@example.invalid" },
  expires: 1000,
  connections: new Set(),
  workspaces: new Set(["formerly-authorized"]),
  overviews: new Map(),
});
async function temp(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "acs-auth-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return path.join(dir, "sessions.enc");
}
test("encrypted sessions survive shutdown with stable identity, but runtime authorization caches do not", async (t) => {
  const file = await temp(t),
    store = new AuthSessions({ file, binding: "connection", now: () => 0 });
  let closed = 0;
  const session = record();
  session.connections.add(() => closed++);
  store.set(id, session);
  store.close();
  assert.equal(closed, 1);
  const raw = await readFile(file, "utf8");
  for (const secret of [id, generation, session.token, session.user.email])
    assert.ok(!raw.includes(secret));
  if (process.platform !== "win32") {
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await stat(file + ".key")).mode & 0o777, 0o600);
  }
  const restored = new AuthSessions({
    file,
    binding: "connection",
    now: () => 100,
  });
  assert.equal(restored.get(id).token, session.token);
  assert.equal(restored.get(id).generation, generation);
  assert.equal(Object.hasOwn(restored.get(id), "workspaces"), false);
  assert.equal(restored.get(id).connections.size, 0);
  restored.delete(id);
  restored.close();
  assert.equal(
    new AuthSessions({ file, binding: "connection", now: () => 100 }).size,
    0,
  );
});
test("expired rows are not revived; new logins atomically replace old cookie IDs", async (t) => {
  const file = await temp(t),
    store = new AuthSessions({ file, binding: "connection", now: () => 0 });
  store.set(id, record());
  const next = "c".repeat(64);
  store.rotate(id, next, { ...record(), id: next });
  const restored = new AuthSessions({
    file,
    binding: "connection",
    now: () => 0,
  });
  assert.equal(restored.has(id), false);
  assert.equal(restored.has(next), true);
  assert.equal(
    new AuthSessions({ file, binding: "connection", now: () => 1000 }).size,
    0,
  );
});
test("foreign backends and corrupted ciphertext fail closed; POSIX additionally checks mode", async (t) => {
  const file = await temp(t),
    store = new AuthSessions({ file, binding: "one", now: () => 0 });
  store.set(id, record());
  assert.throws(
    () => new AuthSessions({ file, binding: "two", now: () => 0 }),
    /authentication failed/,
  );
  const { writeFile } = await import("node:fs/promises");
  const saved = JSON.parse(await readFile(file, "utf8"));
  saved.tag = Buffer.alloc(16).toString("base64");
  await writeFile(file, JSON.stringify(saved), { mode: 0o600 });
  assert.throws(
    () => new AuthSessions({ file, binding: "one", now: () => 0 }),
    /authentication failed/,
  );
  if (process.platform !== "win32") {
    await chmod(file + ".key", 0o644);
    assert.throws(
      () => new AuthSessions({ file, binding: "one" }),
      /permissions/,
    );
  }
});
test("session key paths must refer to a regular file, not a link", async (t) => {
  const file = await temp(t);
  new AuthSessions({ file, binding: "one" });
  const other = await temp(t);
  try {
    await symlink(file + ".key", other + ".key", "file");
  } catch (error) {
    if (process.platform === "win32" && error.code === "EPERM")
      return t.skip("Windows account cannot create symlinks");
    throw error;
  }
  assert.throws(() => new AuthSessions({ file: other, binding: "one" }));
});
