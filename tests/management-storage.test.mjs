import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { IssueGroups } from "../server/issue-groups.mjs";
import { GroupStore } from "../server/groups.mjs";
import { bindManagementStorage } from "../server/management-storage-migration.mjs";
import { roomIdentity, scopeIdentity } from "../server/connection-identity.mjs";

const stamp = "2026-11-05T00:00:00.123456789Z";
async function directory(t) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "connection-storage-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
function room(
  engine,
  user = "same:principal",
  scope = "same:scope",
  group = "same-group",
) {
  const key = engine.key(user, scope, group);
  engine.db
    .prepare("INSERT OR IGNORE INTO rooms VALUES(?,?,?,?,?)")
    .run(
      key,
      user,
      scope,
      group,
      JSON.stringify({ issue_id: "same-issue", created_at: stamp }),
    );
  return key;
}

test("two connections with identical principal/scope/group/comment IDs retain independent entries and credentials", async (t) => {
  const dir = await directory(t),
    file = path.join(dir, "history.sqlite");
  const group = { id: "same-group", agent_ids: [], issue_id: "same-issue" };
  const first = new IssueGroups({
    file,
    interval: 0,
    connectionId: "conn:one",
    getGroup: async () => group,
  });
  const second = new IssueGroups({
    file,
    interval: 0,
    connectionId: "conn",
    getGroup: async () => group,
  });
  t.after(async () => {
    await first.close();
    await second.close();
  });
  const a = room(first),
    b = room(second);
  const readA = async () => [
    {
      id: "same-comment",
      content: "private A",
      created_at: stamp,
      author_type: "member",
    },
  ];
  const readB = async () => [
    {
      id: "same-comment",
      content: "private B",
      created_at: stamp,
      author_type: "member",
    },
  ];
  first.remember("same:principal", "same:scope", readA);
  second.remember("same:principal", "same:scope", readB);
  await first.syncExternal(a, { upstream: readA });
  await second.syncExternal(b, { upstream: readB });
  const left = first.entries(a)[0],
    right = second.entries(b)[0];
  assert.notEqual(left.id, right.id);
  assert.notEqual(left.id, "same-comment");
  assert.equal(left.comment_id, right.comment_id);
  assert.equal(left.sourceRef.connectionId, "conn:one");
  assert.equal(right.content, "private B");
  assert.equal(first.entry(right.id), null);
  assert.equal(first.room(b), null);
  assert.equal(first.entries(b).length, 0);
  assert.equal(
    first.actors.get(first.actorKey("same:principal", "same:scope")).upstream,
    readA,
  );
  const wakes = [];
  first.wake = (key) => wakes.push(key);
  first.wakeAutomations = () => {};
  first.tick();
  assert.deepEqual(wakes, [a]);
  assert.throws(
    () => first.insert(b, "foreign", { content: "must refuse" }),
    (e) => e.status === 403,
  );
  // Reconciliation uses (room, native source), never repeats an external entry.
  await first.syncExternal(a, { upstream: readA });
  assert.equal(first.entries(a).length, 1);
});

test("group JSON and project read watermarks do not fall back to another connection or unbound legacy scope", async (t) => {
  const dir = await directory(t),
    file = path.join(dir, "groups.json");
  const first = new GroupStore(file, { connectionId: "a" }),
    second = new GroupStore(file, { connectionId: "b" });
  await first.transaction((db) => {
    db.scopes["same:principal:same:scope"] = [{ id: "same", title: "unbound" }];
    db.scopes[first.scopeKey("same:principal", "same:scope")] = [
      { id: "same", title: "A" },
    ];
    db.scopes[second.scopeKey("same:principal", "same:scope")] = [
      { id: "same", title: "B" },
    ];
    db.views = {
      [first.scopeKey("same:principal", "same:scope")]: { project: stamp },
    };
  });
  const read = (store, endpoint) =>
    store.handle({
      endpoint,
      method: "GET",
      data: {},
      user: "same:principal",
      workspace: "same:scope",
    });
  assert.equal((await read(first, "/app/groups")).data[0].title, "A");
  assert.equal((await read(second, "/app/groups")).data[0].title, "B");
  assert.deepEqual((await read(second, "/app/project-views")).data, {});
  assert.equal(
    (await first.read()).scopes["same:principal:same:scope"][0].title,
    "unbound",
  );
});

test("explicit offline binding is repeatable and preserves backup, signed recovery, sequences, native IDs and read watermarks", async (t) => {
  const dir = await directory(t),
    source = path.join(dir, "original"),
    target = path.join(dir, "bound");
  await fs.mkdir(source);
  const old = new IssueGroups({
    file: path.join(source, "group-conversations.sqlite"),
    interval: 0,
  });
  const legacy = "user:opaque-scope:group";
  old.db
    .prepare("INSERT INTO rooms VALUES(?,?,?,?,?)")
    .run(
      legacy,
      "user",
      "opaque-scope",
      "group",
      JSON.stringify({
        read_seq: 41,
        memory: { through: 41, items: ["kept"] },
        pinned: "kept",
      }),
    );
  old.db
    .prepare("INSERT INTO entries(seq,id,room,source,data) VALUES(?,?,?,?,?)")
    .run(
      41,
      "native-comment",
      legacy,
      "issue:native-comment",
      JSON.stringify({
        id: "native-comment",
        external: true,
        comment_id: "native-comment",
        content: "kept",
        topic_id: "native-comment",
        attachments: [{ id: "native-comment" }],
      }),
    );
  old.db
    .prepare("INSERT INTO turns VALUES(?,?,?,?,?)")
    .run(
      "turn",
      legacy,
      "client",
      "sig",
      JSON.stringify({
        user_entry: "native-comment",
        source_session_id: "native-comment",
        task_id: "native-comment",
      }),
    );
  old.db
    .prepare("INSERT INTO imports VALUES(?,?,?)")
    .run(
      legacy,
      "native-message",
      JSON.stringify({ id: "native-comment", task_id: "native-comment" }),
    );
  const metadata = {
    version: 1,
    id: "aaaa",
    group_id: "group",
    role: "assistant",
    parent_entry: "native-comment",
    topic_id: "native-comment",
    created_at: stamp,
    seq: 41,
    content_length: 6,
  };
  metadata.signature = old.sign(metadata, "signed");
  const comment = {
    id: "archived",
    created_at: stamp,
    content: `<!-- agent-chat-message:aaaa -->\n<!-- agent-chat-origin:${Buffer.from(JSON.stringify(metadata)).toString("base64url")} -->\nAgent\n\nsigned`,
  };
  await old.close();
  const json = {
    schema: 1,
    scopes: {
      "user:opaque-scope": [
        { id: "group", issue_id: "same-issue", lanes: { a: "session" } },
      ],
      "ambiguous:unknown": [{ id: "private" }],
    },
    views: { "user:opaque-scope": { project: stamp } },
  };
  await fs.writeFile(path.join(source, "groups.json"), JSON.stringify(json));
  const before = await fs.readFile(path.join(source, "groups.json"));
  const first = await bindManagementStorage({
    source,
    target,
    connectionId: "original:connection",
  });
  assert.equal(first.rooms, 1);
  assert.equal(first.entries, 1);
  assert.deepEqual(first.quarantinedScopes, ["ambiguous:unknown"]);
  const second = await bindManagementStorage({
    source,
    target,
    connectionId: "original:connection",
  });
  assert.equal(second.alreadyBound, true);
  assert.equal(second.rooms, first.rooms);
  assert.deepEqual(await fs.readFile(path.join(source, "groups.json")), before);
  const current = new IssueGroups({
    file: path.join(target, "group-conversations.sqlite"),
    interval: 0,
    connectionId: "original:connection",
    getGroup: async () => ({ id: "group" }),
  });
  const foreign = new IssueGroups({
    file: path.join(target, "group-conversations.sqlite"),
    interval: 0,
    connectionId: "other",
  });
  t.after(async () => {
    await current.close();
    await foreign.close();
  });
  const key = roomIdentity(
    "original:connection",
    "user",
    "opaque-scope",
    "group",
  );
  const entry = current.entries(key)[0];
  assert.equal(entry.seq, 41);
  assert.notEqual(entry.id, "native-comment");
  assert.equal(entry.comment_id, "native-comment");
  assert.equal(entry.attachments[0].id, "native-comment");
  assert.equal(entry.topic_id, entry.id);
  assert.equal(current.turns(key)[0].user_entry, entry.id);
  assert.equal(current.turns(key)[0].task_id, "native-comment");
  assert.equal(
    JSON.parse(
      current.db.prepare("SELECT data FROM imports WHERE room=?").get(key).data,
    ).id,
    "native-comment",
  );
  assert.equal(current.room(key).read_seq, 41);
  assert.equal(current.room(key).memory.through, 41);
  assert.equal(current.decoded(comment, "group", key).content, "signed");
  assert.equal(foreign.decoded(comment, "group"), null);
  const groups = JSON.parse(
    await fs.readFile(path.join(target, "groups.json"), "utf8"),
  );
  assert.equal(
    groups.views[scopeIdentity("original:connection", "user", "opaque-scope")]
      .project,
    stamp,
  );
  assert.equal(groups.scopes["ambiguous:unknown"][0].id, "private");
  assert.equal(foreign.entries(key).length, 0);
  await current.restore(key, {
    upstream: async () => [
      {
        id: "native-comment",
        content: "kept",
        created_at: stamp,
        author_type: "member",
      },
      comment,
    ],
  });
  assert.equal(current.entry("aaaa").parent_entry, entry.id);
  assert.equal(current.entry("aaaa").topic_id, entry.id);
  assert.deepEqual(
    await fs.readFile(path.join(source, "group-conversations.sqlite.key")),
    await fs.readFile(path.join(target, "group-conversations.sqlite.key")),
  );
  await assert.rejects(
    bindManagementStorage({ source, target, connectionId: "other" }),
    /changed/,
  );
});

test("failed binding leaves the source backup intact and never publishes a partial destination", async (t) => {
  const dir = await directory(t),
    source = path.join(dir, "source"),
    target = path.join(dir, "bad-target");
  await fs.mkdir(source);
  const engine = new IssueGroups({
    file: path.join(source, "group-conversations.sqlite"),
    interval: 0,
  });
  await engine.close();
  await fs.writeFile(
    path.join(source, "group-conversations.sqlite.key"),
    "invalid",
  );
  const before = await fs.readFile(
    path.join(source, "group-conversations.sqlite"),
  );
  await assert.rejects(
    bindManagementStorage({ source, target, connectionId: "original" }),
    /signing key/,
  );
  assert.deepEqual(
    await fs.readFile(path.join(source, "group-conversations.sqlite")),
    before,
  );
  await assert.rejects(fs.stat(target), (e) => e.code === "ENOENT");
});
