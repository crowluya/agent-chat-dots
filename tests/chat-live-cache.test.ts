import test from "node:test";
import assert from "node:assert/strict";
import { createChatSessionCache } from "../src/chat-session-cache.ts";
import {
  directConfirmed,
  applyDirectPage,
  reconcileDirectHistory,
} from "../src/direct-history.ts";
import { historyCacheKey } from "../src/chat-history-cache.ts";
const key = historyCacheKey("p", "w", "direct", "s");
const row = (n: number) => ({
  id: String(n),
  chat_session_id: "s",
  role: "assistant" as const,
  content: `body ${n}`,
  created_at: new Date(100000 + n * 1000).toISOString(),
});
const page = (a: number, b: number, more = true) => ({
  messages: Array.from({ length: b - a + 1 }, (_, i) => row(a + i)),
  has_more: more,
  limit: 20,
  next_cursor: { id: String(a), created_at: row(a).created_at },
});
const push = (n: number) => ({
  type: "chat:message",
  payload: {
    chat_session_id: "s",
    message_id: String(n),
    role: "assistant",
    content: row(n).content,
    created_at: row(n).created_at,
  },
});
function harness() {
  const values = new Map<string, string>();
  const storage = {
    getItem: (k: string) => values.get(k) || null,
    setItem: (k: string, v: string) => {
      values.set(k, v);
    },
    removeItem: (k: string) => {
      values.delete(k);
    },
  };
  const cache = createChatSessionCache("owner", storage);
  cache.sessions.set("list", [
    { id: "s", title: "S", status: "active" },
  ] as any);
  return { cache, storage };
}
test("full native messages update unopened and visible cache immediately without a read; duplicate frames preserve REST metadata", () => {
  const { cache, storage } = harness();
  let updates = 0;
  const stop = cache.subscribe("direct", key, () => updates++);
  cache.direct.set(key, {
    messages: [{ ...row(80), attachments: [{ id: "attachment" } as any] }],
    cursors: { s: page(61, 80).next_cursor },
  });
  assert.equal(updates, 0);
  assert.equal(cache.ingest("p", "w", push(81)), true);
  assert.equal(updates, 1);
  assert.equal(cache.direct.get(key)?.messages.at(-1)?.content, "body 81");
  assert.equal(cache.ingest("p", "w", push(80)), false);
  assert.equal(
    cache.direct.get(key)?.messages[0].attachments?.[0].id,
    "attachment",
  );
  cache.flush();
  const reload = createChatSessionCache("owner", storage);
  assert.equal(reload.direct.get(key)?.messages.at(-1)?.id, "81");
  assert.deepEqual(
    directConfirmed(reload.direct.get(key)).map((m) => m.id),
    ["80"],
  );
  stop();
  cache.direct.delete(key);
  assert.equal(updates, 1);
});
test("unknown/archived sessions, malformed frames and hidden onboarding messages cannot populate a preview", () => {
  const { cache } = harness();
  for (const payload of [
    { ...push(1).payload, chat_session_id: "unknown" },
    { ...push(1).payload, role: "system" },
    { ...push(1).payload, created_at: "bad" },
    { ...push(1).payload, message_kind: "onboarding_kickoff" },
    { chat_session_id: "s" },
  ])
    assert.equal(
      cache.ingest("p", "w", { type: "chat:message", payload }),
      false,
    );
  cache.sessions.set("list", [
    { id: "s", title: "S", status: "archived" },
  ] as any);
  assert.equal(cache.ingest("p", "w", push(1)), false);
  assert.equal(cache.direct.get(key), undefined);
});
test("a pushed tail cannot falsely close an offline gap, even after reload or a view cache write", async () => {
  const { cache, storage } = harness();
  cache.direct.set(key, {
    messages: page(61, 80).messages,
    cursors: { s: page(61, 80).next_cursor },
  });
  cache.ingest("p", "w", push(101));
  cache.direct.set(key, {
    messages: cache.direct.get(key)!.messages,
    cursors: { s: null },
  });
  cache.flush();
  const reload = createChatSessionCache("owner", storage);
  const saved = reload.direct.get(key)!;
  let calls = 0;
  const update = await reconcileDirectHistory(
    page(82, 101),
    directConfirmed(saved),
    async () => {
      calls++;
      return page(61, 81);
    },
  );
  assert.equal(calls, 1);
  const merged = applyDirectPage(saved, "s", update.page, update.reset);
  assert.deepEqual(
    merged.messages.map((m) => Number(m.id)),
    Array.from({ length: 41 }, (_, i) => 61 + i),
  );
  assert.equal(merged.confirmedIds, undefined);
});
test("live arrivals during a REST read survive; a server-confirmed page clears only its acknowledged pushes", () => {
  const { cache } = harness();
  cache.direct.set(key, {
    messages: page(61, 80).messages,
    cursors: { s: page(61, 80).next_cursor },
  });
  cache.ingest("p", "w", push(81));
  cache.ingest("p", "w", push(82));
  let update = applyDirectPage(cache.direct.get(key)!, "s", page(62, 81));
  assert.equal(update.messages.at(-1)?.id, "82");
  assert(!directConfirmed(update).some((m) => m.id === "82"));
  update = applyDirectPage(update, "s", page(63, 82));
  assert.equal(update.confirmedIds, undefined);
  const same = { ...row(83), created_at: row(82).created_at };
  const late = {
    ...update,
    messages: [...update.messages, same],
    confirmedIds: update.messages.map((m) => m.id),
  };
  assert.equal(
    applyDirectPage(late, "s", page(63, 82)).messages.at(-1)?.id,
    "83",
  );
});
test("cached group previews retain only previously visible automation bytes; reload does not renew access proof or expiry", () => {
  const { storage } = harness();
  let now = 100;
  const cache = createChatSessionCache("owner", storage, () => now);
  const allowed = {
      ...row(1),
      seq: 1,
      speaker: "Bot",
      automation: { id: "a" },
    },
    denied = { ...row(2), seq: 2, speaker: "Bot", automation: { id: "b" } };
  const snapshot: any = {
    page: {
      messages: [allowed, denied],
      turns: [],
      automation_access: { a: true, b: false },
    },
    messages: [allowed, denied],
    cursor: 2,
    more: null,
  };
  cache.group.set("g", snapshot);
  cache.flush();
  now += 61_000;
  assert.equal(cache.groupAccessChecked(cache.group.get("g")!), false);
  const reload = createChatSessionCache("owner", storage, () => now);
  assert.deepEqual(
    reload.group.get("g")!.messages.map((m) => m.id),
    ["1"],
  );
  assert.equal(reload.groupAccessChecked(reload.group.get("g")!), false);
  let updates = 0;
  reload.subscribe("group", "g", () => updates++);
  reload.group.set(
    "g",
    {
      ...snapshot,
      page: { ...snapshot.page, automation_access: { a: false, b: false } },
    },
    "sync",
  );
  assert.deepEqual(reload.group.get("g")!.messages, []);
  assert.equal(updates, 1);
  reload.flush();
  assert.deepEqual(
    createChatSessionCache("owner", storage, () => now).group.get("g")!
      .messages,
    [],
  );
  now = 24 * 60 * 60_000 + 61_100;
  assert.equal(
    createChatSessionCache("owner", storage, () => now).group.get("g"),
    undefined,
  );
});

test("revocation ignores delayed live frames until a successful REST validation restores access", () => {
  const { cache } = harness();
  cache.direct.set(key, { messages: [row(1)], cursors: { s: null } });
  cache.direct.delete(key);
  assert.equal(cache.ingest("p", "w", push(2)), false);
  cache.direct.set(key, { messages: [row(1)], cursors: { s: null } }, "sync");
  assert.equal(cache.ingest("p", "w", push(2)), true);
});
test("pushing beyond the cache bound advances the older-history cursor without skipping the evicted row", () => {
  const { cache } = harness();
  cache.direct.set(key, {
    messages: page(1, 200).messages,
    cursors: { s: page(1, 200).next_cursor },
  });
  cache.ingest("p", "w", push(201));
  const saved = cache.direct.get(key)!;
  assert.equal(saved.messages.length, 200);
  assert.equal(saved.messages[0].id, "2");
  assert.equal(saved.cursors.s?.id, "2");
  assert(!saved.confirmedIds?.includes("1"));
});
test("legacy asynchronous disk previews filter denied automation without refreshing their timestamps", async () => {
  let time = 100;
  const permitted = {
      ...row(1),
      seq: 1,
      speaker: "bot",
      automation: { id: "a" },
    },
    denied = { ...row(2), seq: 2, speaker: "bot", automation: { id: "b" } };
  const snapshot = {
    messages: [permitted, denied],
    page: {
      messages: [permitted, denied],
      turns: [],
      automation_access: { a: true },
    },
    cursor: 2,
    more: null,
  };
  let raw = JSON.stringify({
    owner: "owner",
    caches: { group: [["g", { at: 100, value: snapshot }]] },
  });
  const disk = {
    load: async () => raw,
    save: async (s: string) => {
      raw = s;
    },
    remove: async () => {
      raw = "";
    },
  };
  time += 61_000;
  const cache = createChatSessionCache("owner", undefined, () => time, disk);
  await cache.ready;
  assert.deepEqual(
    cache.group.get("g")!.messages.map((m) => m.id),
    ["1"],
  );
  assert.equal(cache.group.snapshot()[0][1].at, 100);
  assert.equal(cache.groupAccessChecked(cache.group.get("g")!), false);
});

test("a shared background tail cannot advance the older-history cursor past the retained visible baseline", () => {
  const old = {
    messages: [...page(61, 80).messages, ...page(162, 181).messages],
    cursors: { s: page(162, 181).next_cursor },
    confirmedIds: page(61, 80).messages.map((m) => m.id),
  };
  const updated = applyDirectPage(old, "s", page(62, 181));
  assert.equal(updated.messages[0].id, "61");
  assert.equal(updated.cursors.s?.id, "61");
});
