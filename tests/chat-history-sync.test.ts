import test from "node:test";
import assert from "node:assert/strict";
import { createChatHistorySync } from "../src/chat-history-sync.ts";
import { createChatSessionCache } from "../src/chat-session-cache.ts";
import { historyCacheKey } from "../src/chat-history-cache.ts";

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
const key = (kind: string, id: string) => historyCacheKey("p", "w", kind, id);
const session = (id: string, unread = false, at = "2026-11-10T00:00:00Z") => ({
  id,
  title: id,
  status: "active",
  has_unread: unread,
  unread_count: unread ? 1 : 0,
  updated_at: at,
});
const group = (id: string) => ({
  id,
  title: id,
  agent_ids: [],
  project_ids: [],
  lanes: {},
  unread_count: 1,
  revision: 1,
});
const message = (id: string, n = 1) => ({
  id: `${id}-${n}`,
  role: "assistant",
  content: `message ${n}`,
  chat_session_id: id,
  created_at: new Date(1_000_000 + n * 1000).toISOString(),
});
const page = (id: string, n = 1) => ({
  messages: [message(id, n)],
  has_more: false,
});
const groupPage = (id: string) => ({
  group: { id },
  backend: "issue",
  messages: [{ ...message(id), speaker: "Agent", seq: 1 }],
  turns: [],
  latest_seq: 1,
  next_before: null,
});
function harness() {
  let time = 10_000,
    valid = true;
  const cache = createChatSessionCache();
  const calls: {
    path: string;
    signal: AbortSignal;
    resolve: (value: any) => void;
    reject: (error: unknown) => void;
  }[] = [];
  const sync = createChatHistorySync({
    cache,
    principal: "p",
    workspace: "w",
    current: () => valid,
    now: () => time,
    read: <T>(path: string, workspace: string, init: any) => {
      assert.equal(workspace, "w");
      assert.equal(init.requestPriority, "background");
      assert.equal(init.method, undefined);
      return new Promise<T>((resolve, reject) =>
        calls.push({ path, signal: init.signal, resolve, reject }),
      );
    },
  });
  const lists = async (sessions: any[] = [], groups: any[] = []) => {
    const start = calls.length,
      promise = sync.refresh();
    calls[start].resolve(sessions);
    calls[start + 1].resolve(groups);
    await promise;
    await turn();
  };
  return {
    cache,
    calls,
    sync,
    lists,
    advance: (ms: number) => {
      time += ms;
    },
    invalidate: () => {
      valid = false;
    },
  };
}

test("unopened direct/group rooms prefetch unread first with two history requests and no read acknowledgements", async () => {
  const h = harness();
  await h.lists(
    [
      session("read"),
      session("unread", true),
      { ...session("archived", true), status: "archived" },
    ],
    [group("g")],
  );
  assert.equal(h.calls.length, 4);
  assert.match(h.calls[2].path, /unread\/messages/);
  assert.match(h.calls[3].path, /groups\/g\/conversation/);
  h.calls[2].resolve(page("unread"));
  h.calls[3].resolve(groupPage("g"));
  await turn();
  assert.equal(h.calls.length, 5);
  assert.match(h.calls[4].path, /read\/messages/);
  h.calls[4].resolve(page("read"));
  await turn();
  assert.equal(
    h.cache.direct.get(key("direct", "unread"))?.messages[0].content,
    "message 1",
  );
  const saved = h.cache.group.get(key("group", "g"))!;
  assert.equal(saved.messages[0].seq, 1);
  assert.ok(h.cache.groupAccessChecked(saved));
  assert.equal(h.cache.reads.snapshot().length, 0);
  assert.ok(h.calls.every((r) => !r.path.endsWith("/read")));
  h.sync.stop();
});

test("unchanged lists do not redownload history; new metadata and events sync unopened rooms", async () => {
  const h = harness();
  await h.lists([session("s")]);
  h.calls[2].resolve(page("s"));
  await turn();
  await h.lists([session("s")]);
  assert.equal(h.calls.length, 5);
  h.advance(4000);
  await h.lists([session("s", true, "2026-11-10T00:01:00Z")]);
  assert.equal(h.calls.length, 8);
  h.calls[7].resolve(page("s", 2));
  await turn();
  assert.equal(h.cache.direct.get(key("direct", "s"))?.messages[0].id, "s-2");
  h.advance(4000);
  h.sync.invalidate("direct", "s");
  assert.equal(h.calls.length, 9);
  h.calls[8].resolve(page("s", 3));
  await turn();
  assert.equal(h.cache.direct.get(key("direct", "s"))?.messages[0].id, "s-3");
  h.sync.stop();
});

test("foreground reads take priority and a late background result cannot overwrite the open room", async () => {
  const h = harness();
  h.sync.foreground("direct:open");
  await h.lists([session("open", true), session("s")]);
  assert.equal(h.calls.length, 3);
  assert.match(h.calls[2].path, /s\/messages/);
  h.sync.foreground("direct:s");
  assert.equal(h.calls[2].signal.aborted, false);
  h.cache.direct.set(key("direct", "s"), {
    messages: [message("s", 10)] as any,
    cursors: { s: null },
  });
  h.calls[2].resolve(page("s", 1));
  await turn();
  assert.equal(h.cache.direct.get(key("direct", "s"))?.messages[0].id, "s-10");
  h.sync.stop();
});

test("503 retains local history and backs off; 403 removes transcript, positions and read watermarks", async () => {
  const h = harness();
  h.cache.direct.set(key("direct", "s"), {
    messages: [message("s")] as any,
    cursors: { s: null },
  });
  h.cache.positions.set(key("direct", "s"), {
    following: false,
    offset: 0,
    scrollTop: 10,
  });
  h.cache.reads.set("s", "1");
  await h.lists([session("s")]);
  h.calls[2].reject({ status: 503 });
  await turn();
  assert.ok(h.cache.direct.get(key("direct", "s")));
  h.sync.tick();
  assert.equal(h.calls.length, 3);
  h.advance(6001);
  h.sync.tick();
  assert.equal(h.calls.length, 4);
  h.calls[3].reject({ status: 403 });
  await turn();
  assert.equal(h.cache.direct.get(key("direct", "s")), undefined);
  assert.equal(h.cache.positions.get(key("direct", "s")), undefined);
  assert.equal(h.cache.reads.get("s"), undefined);
  h.sync.stop();
});

test("hidden tabs, stopped workers and identity changes abort work and reject late results", async () => {
  for (const mode of ["hidden", "stopped", "identity"]) {
    const h = harness();
    await h.lists([session("s")]);
    if (mode === "hidden") h.sync.visible(false);
    else if (mode === "stopped") h.sync.stop();
    else h.invalidate();
    if (mode !== "identity") assert.ok(h.calls[2].signal.aborted);
    h.calls[2].resolve(page("s"));
    await turn();
    assert.equal(h.cache.direct.get(key("direct", "s")), undefined);
    h.sync.stop();
  }
});

test("slow list responses cannot replace newer foreground lists; removed rooms are purged", async () => {
  const h = harness();
  h.cache.sessions.set("list", [session("old")] as any);
  h.cache.direct.set(key("direct", "old"), {
    messages: [] as any,
    cursors: { old: null },
  });
  const p = h.sync.refresh();
  h.cache.sessions.set("list", [session("new")] as any);
  h.calls[0].resolve([session("stale")]);
  h.calls[1].resolve([]);
  await p;
  await turn();
  assert.equal(h.cache.sessions.get("list")?.[0].id, "new");
  assert.ok(h.calls.every((r) => !r.path.includes("/stale/")));
  for (const c of h.calls.slice(2)) c.resolve(page("new"));
  await turn();
  await h.lists([]);
  assert.equal(h.cache.direct.get(key("direct", "new")), undefined);
  h.sync.stop();
});

test("overlapping tails keep older cached messages and cursor; disjoint tails never create a hidden gap", async () => {
  const h = harness();
  h.cache.direct.set(key("direct", "s"), {
    messages: [1, 2, 3].map((n) => message("s", n)) as any,
    cursors: { s: { created_at: message("s").created_at, id: "s-1" } },
  });
  await h.lists([session("s")]);
  h.calls[2].resolve({
    messages: [message("s", 3), message("s", 4)],
    has_more: true,
    next_cursor: { created_at: message("s", 3).created_at, id: "s-3" },
  });
  await turn();
  assert.deepEqual(
    h.cache.direct.get(key("direct", "s"))?.messages.map((m) => m.id),
    ["s-1", "s-2", "s-3", "s-4"],
  );
  assert.equal(h.cache.direct.get(key("direct", "s"))?.cursors.s?.id, "s-1");
  h.advance(4000);
  h.sync.invalidate("direct", "s");
  h.calls[3].resolve({
    messages: [message("s", 10)],
    has_more: true,
    next_cursor: { created_at: message("s", 10).created_at, id: "s-10" },
  });
  await turn();
  assert.deepEqual(
    h.cache.direct.get(key("direct", "s"))?.messages.map((m) => m.id),
    ["s-10"],
  );
  h.sync.stop();
});

test("group authorization from a live prefetch is not restored from persistent storage", async () => {
  let raw: string | undefined;
  const disk = {
    load: async () => raw,
    save: async (value: string) => {
      raw = value;
    },
    remove: async () => {
      raw = undefined;
    },
  };
  const cache = createChatSessionCache("owner", undefined, Date.now, disk);
  await cache.ready;
  const snapshot = {
    page: groupPage("g"),
    messages: groupPage("g").messages,
    more: null,
    cursor: 1,
  } as any;
  cache.group.set("g", snapshot);
  assert.ok(cache.groupAccessChecked(snapshot));
  await cache.settled();
  const next = createChatSessionCache("owner", undefined, Date.now, disk);
  await next.ready;
  assert.ok(next.group.get("g"));
  assert.equal(next.groupAccessChecked(next.group.get("g")!), false);
});

test("a slow first pass reaches unseen rooms instead of endlessly refreshing the first rooms", async () => {
  const h = harness();
  await h.lists([session("a"), session("b"), session("c"), session("d")]);
  h.advance(70_000);
  h.calls[2].resolve(page("a"));
  h.calls[3].resolve(page("b"));
  await turn();
  assert.match(h.calls[4].path, /c\/messages/);
  assert.match(h.calls[5].path, /d\/messages/);
  h.calls[4].resolve(page("c"));
  h.calls[5].resolve(page("d"));
  await turn();
  h.sync.stop();
});

test("messages sharing a native second-precision timestamp retain their server order across a prefetched overlap", async () => {
  const h = harness(),
    stamp = message("s").created_at;
  const row = (n: number) => ({ ...message("s", n), created_at: stamp });
  h.cache.direct.set(key("direct", "s"), {
    messages: [row(1), row(2), row(3)] as any,
    cursors: { s: { created_at: stamp, id: "s-1" } },
  });
  await h.lists([session("s")]);
  h.calls[2].resolve({
    messages: [row(3), row(4)],
    has_more: true,
    next_cursor: { created_at: stamp, id: "s-3" },
  });
  await turn();
  assert.deepEqual(
    h.cache.direct.get(key("direct", "s"))?.messages.map((m) => m.id),
    ["s-1", "s-2", "s-3", "s-4"],
  );
  h.sync.stop();
});
