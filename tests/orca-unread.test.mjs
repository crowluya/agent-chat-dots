import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { OrcaUnread } from "../server/providers/orca/unread.mjs";

const sample = (entries, { source = "journal-epoch", floor = 0, head = entries.at(-1)?.[1] ?? 0 } = {}) =>
  ({ source, floor, head, entries });

test("Orca unread starts from existing history, counts new stable ids once, and only clears shown ids", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const unread = new OrcaUnread(() => db);
  assert.equal(unread.observe("owner", "bot/one", sample([["old", 1]])).count, 0);
  const first = unread.observe("owner", "bot/one", sample([["old", 1], ["new", 2]]));
  assert.deepEqual(first.ids, ["new"]);
  assert.deepEqual(unread.observe("owner", "bot/one", sample([["old", 1], ["new", 2]])), first);
  assert.equal(unread.read("other", "bot/one", ["new"]).count, 0);
  assert.deepEqual(unread.read("owner", "bot/one", ["not-shown"]), first);

  const reopened = new OrcaUnread(() => db);
  const next = reopened.observe("owner", "bot/one", sample([["old", 1], ["new", 2], ["newer", 3]]));
  assert.deepEqual(next.ids, ["new", "newer"]);
  const read = reopened.read("owner", "bot/one", ["new"]);
  assert.deepEqual(read.ids, ["newer"]);
  assert.ok(read.revision > next.revision);
  assert.deepEqual(unread.observe("owner", "bot/one", sample([["new", 2], ["newer", 3]], { floor: 2 })), read);
});

test("Orca group late replies appear below a previously observed post and a truncated history uses a dot", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const unread = new OrcaUnread(() => db);
  const room = "group/g";
  unread.observe("owner", room, sample([["old", 23]], { source: "group", floor: 20, head: 30 }));
  assert.deepEqual(
    unread.observe("owner", room, sample([["old", 23], ["late-bot", 25]], { source: "group", floor: 21, head: 30 })).ids,
    ["late-bot"],
  );
  const gap = unread.observe("owner", room, sample([["recent", 81]], { source: "group", floor: 55 }));
  assert.deepEqual(gap.ids, ["late-bot", "recent"]);
  assert.equal(gap.count, null);
  assert.equal(unread.read("owner", room, gap.ids).count, 0);
  assert.equal(unread.observe("owner", room, sample([["recent", 81], ["next", 82]], { source: "group", floor: 56 })).count, 1);
});

test("Orca unread batches concurrent requests and keeps a room's last status through transient sample failures", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const grant = { userId: "owner", workspaceId: "work" };
  let ids = [];
  let calls = 0;
  const unread = new OrcaUnread(
    () => db,
    async () => {
      calls++;
      return { runtimeId: "runtime", targets: [{ kind: "direct", id: "room" }] };
    },
    async () => {
      if (!ids) throw Error("temporarily offline");
      return sample(ids);
    },
  );
  assert.equal(unread.scan(grant), unread.scan(grant));
  await unread.scan(grant);
  assert.equal(calls, 1);
  ids = [["reply", 1]];
  const result = await unread.scan(grant);
  ids = null;
  assert.deepEqual((await unread.scan(grant)).rooms, result.rooms);
  assert.deepEqual(result.rooms["direct/room"].ids, ["reply"]);
});
