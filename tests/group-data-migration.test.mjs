import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { IssueGroups } from "../server/issue-groups.mjs";
import {
  migrateGroupData,
  conversationFingerprint,
} from "../server/group-data-migration.mjs";
const archive = "group-conversations.sqlite";
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "acs-migration-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = async (name, populated = false) => {
    const folder = path.join(dir, name);
    await fs.mkdir(folder);
    const engine = new IssueGroups({
      file: path.join(folder, archive),
      interval: 0,
    });
    if (populated) {
      engine.db.prepare("INSERT INTO rooms VALUES(?,?,?,?,?)").run(
        "u:w:g",
        "u",
        "w",
        "g",
        JSON.stringify({
          pinned: "keep",
          read_seq: 42,
          memory: { through: 42, items: [] },
        }),
      );
      engine.db
        .prepare(
          "INSERT INTO entries(seq,id,room,source,data) VALUES(?,?,?,?,?)",
        )
        .run(
          42,
          "entry",
          "u:w:g",
          "user:client",
          JSON.stringify({ content: "original", seq: 42 }),
        );
    }
    await engine.close();
    return folder;
  };
  return { dir, source, target: path.join(dir, "shared") };
}

test("offline migration retains scoped settings, exact history sequences and signing key when the other device is empty", async (t) => {
  const f = await fixture(t),
    desktop = await f.source("desktop", true),
    phone = await f.source("phone");
  const group = {
    id: "g",
    issue_id: "linked-issue",
    revision: 7,
    agent_ids: ["a"],
    resources: { issues: ["linked-issue"] },
  };
  await fs.writeFile(
    path.join(desktop, "groups.json"),
    JSON.stringify({
      schema: 1,
      scopes: { "u:w": [group], "other:w": [{ id: "g", title: "private" }] },
      views: { "u:w": { p: "2026-10-20T00:00:00.123456789Z" } },
    }),
  );
  const before = conversationFingerprint(path.join(desktop, archive));
  const oldEngine = new IssueGroups({
    file: path.join(desktop, archive),
    interval: 0,
  });
  const metadata = { version: 1, group_id: "g", seq: 42 };
  const signature = oldEngine.sign(metadata, "original");
  await oldEngine.close();
  const result = await migrateGroupData({
    sources: [desktop, phone],
    target: f.target,
  });
  assert.equal(result.groups, 2);
  assert.equal(result.scopes, 2);
  const next = JSON.parse(
    await fs.readFile(path.join(f.target, "groups.json"), "utf8"),
  );
  assert.deepEqual(next.scopes["u:w"], [group]);
  assert.equal(next.scopes["other:w"][0].title, "private");
  assert.equal(next.views["u:w"].p, "2026-10-20T00:00:00.123456789Z");
  assert.equal(
    conversationFingerprint(path.join(f.target, archive)).hash,
    before.hash,
  );
  assert.equal(
    conversationFingerprint(path.join(desktop, archive)).hash,
    before.hash,
  );
  assert.deepEqual(
    await fs.readFile(path.join(f.target, archive + ".key")),
    await fs.readFile(path.join(desktop, archive + ".key")),
  );
  const engine = new IssueGroups({
    file: path.join(f.target, archive),
    interval: 0,
  });
  assert.equal(engine.sign(metadata, "original"), signature);
  // This utility copies old bytes. Unbound legacy rooms stay quarantined
  // until the explicit original-connection migration is performed.
  assert.equal(engine.room("u:w:g"), null);
  assert.equal(
    JSON.parse(
      engine.db.prepare("SELECT data FROM rooms WHERE k=?").get("u:w:g").data,
    ).read_seq,
    42,
  );
  engine.db
    .prepare("INSERT INTO entries(id,room,source,data) VALUES(?,?,?,?)")
    .run("second", "u:w:g", "second", JSON.stringify({ content: "next" }));
  assert.equal(
    engine.db.prepare("SELECT MAX(seq) AS seq FROM entries").get().seq,
    43,
  );
  await engine.close();
  assert.equal((await fs.stat(f.target)).mode & 0o777, 0o700);
  assert.equal(
    (await fs.stat(path.join(f.target, archive + ".key"))).mode & 0o777,
    0o600,
  );
  await assert.rejects(
    migrateGroupData({ sources: [desktop, phone], target: f.target }),
    /already exists/,
  );
});

test("migration merges distinct groups and preserves sub-millisecond project read order", async (t) => {
  const f = await fixture(t),
    a = await f.source("a"),
    b = await f.source("b");
  for (const [folder, id, time] of [
    [a, "a", "2026-10-20T00:00:00Z"],
    [b, "b", "2026-10-20T00:00:00.000000001Z"],
  ])
    await fs.writeFile(
      path.join(folder, "groups.json"),
      JSON.stringify({
        schema: 1,
        scopes: { "u:w": [{ id }] },
        views: { "u:w": { p: time } },
      }),
    );
  await migrateGroupData({ sources: [b, a], target: f.target });
  const result = JSON.parse(
    await fs.readFile(path.join(f.target, "groups.json")),
  );
  assert.equal(result.scopes["u:w"].length, 2);
  assert.equal(result.views["u:w"].p, "2026-10-20T00:00:00.000000001Z");
});

test("migration refuses conflicting settings and distinct populated archives without publishing a target", async (t) => {
  const f = await fixture(t),
    a = await f.source("a", true),
    b = await f.source("b", true);
  await assert.rejects(
    migrateGroupData({ sources: [a, b], target: f.target }),
    /Multiple different nonempty/,
  );
  await assert.rejects(fs.stat(f.target), { code: "ENOENT" });
  for (const [folder, title] of [
    [a, "first"],
    [b, "second"],
  ])
    await fs.writeFile(
      path.join(folder, "groups.json"),
      JSON.stringify({ schema: 1, scopes: { "u:w": [{ id: "same", title }] } }),
    );
  await assert.rejects(
    migrateGroupData({ sources: [a, b], target: f.target }),
    /Conflicting group/,
  );
  assert.equal(
    conversationFingerprint(path.join(a, archive)).counts.entries,
    1,
  );
  await fs.writeFile(path.join(a, "groups.json"), "{broken");
  await assert.rejects(
    migrateGroupData({ sources: [a], target: f.target }),
    SyntaxError,
  );
  await fs.unlink(path.join(a, "groups.json"));
  await fs.unlink(path.join(a, archive + ".key"));
  await assert.rejects(
    migrateGroupData({ sources: [a], target: f.target }),
    /Archive key/,
  );
});
