import test from "node:test";
import assert from "node:assert/strict";
import { createChatSessionCache } from "../src/chat-session-cache.ts";
import { chatDiskOwner, type ChatDisk } from "../src/chat-disk.ts";
import {
  chatCachePrincipal,
  cachePrincipal,
} from "../src/management-client.ts";

const context = {
  connectionId: "backend",
  principalId: "alice",
  scopeId: "one",
  generation: "login1",
};
const history = {
  messages: [
    {
      id: "m",
      role: "assistant",
      content: "local message",
      chat_session_id: "s",
      created_at: "2026-11-10",
    },
  ],
  cursors: {},
} as any;
function diskStore() {
  const rows = new Map<string, string>();
  return {
    rows,
    open(owner: string): ChatDisk {
      return {
        load: async () => rows.get(owner),
        save: async (value) => {
          rows.set(owner, value);
        },
        remove: async () => {
          rows.delete(owner);
        },
      };
    },
  };
}

test("persistent chat survives a new login and closed tab, but never another account, workspace or connection", async () => {
  const disk = diskStore();
  const owner = chatDiskOwner(context);
  const first = createChatSessionCache(
    owner,
    undefined,
    Date.now,
    disk.open(owner),
  );
  await first.ready;
  first.direct.set("s", history);
  first.flush();
  await first.settled();
  first.release();
  const nextContext = { ...context, generation: "login2" };
  assert.notEqual(cachePrincipal(context), cachePrincipal(nextContext));
  assert.equal(chatCachePrincipal(context), chatCachePrincipal(nextContext));
  const next = createChatSessionCache(
    chatDiskOwner(nextContext),
    undefined,
    Date.now,
    disk.open(chatDiskOwner(nextContext)),
  );
  await next.ready;
  assert.equal(next.direct.get("s")?.messages[0].content, "local message");
  for (const field of ["connectionId", "principalId", "scopeId"]) {
    const foreign = chatDiskOwner({ ...context, [field]: "other" });
    const cache = createChatSessionCache(
      foreign,
      undefined,
      Date.now,
      disk.open(foreign),
    );
    await cache.ready;
    assert.equal(cache.direct.get("s"), undefined);
  }
  next.direct.delete("s");
  await next.settled();
  const revoked = createChatSessionCache(
    owner,
    undefined,
    Date.now,
    disk.open(owner),
  );
  await revoked.ready;
  assert.equal(revoked.direct.get("s"), undefined);
});

test("persistent history lasts 30 days without refreshing its original age on read", async () => {
  const disk = diskStore(),
    owner = chatDiskOwner(context);
  let now = 1;
  const open = () =>
    createChatSessionCache(owner, undefined, () => now, disk.open(owner));
  const first = open();
  await first.ready;
  first.direct.set("s", history);
  first.flush();
  await first.settled();
  now += 2 * 24 * 60 * 60_000;
  const second = open();
  await second.ready;
  assert.ok(second.direct.get("s"));
  second.flush();
  await second.settled();
  now += 29 * 24 * 60 * 60_000;
  const third = open();
  await third.ready;
  assert.equal(third.direct.get("s"), undefined);
});

test("slow disk cannot resurrect revoked messages, overwrite live messages, or repopulate a cleared cache", async () => {
  const owner = chatDiskOwner(context),
    disk = diskStore();
  const initial = createChatSessionCache(
    owner,
    undefined,
    Date.now,
    disk.open(owner),
  );
  await initial.ready;
  for (const key of ["revoked", "live", "old"])
    initial.direct.set(key, history);
  initial.flush();
  await initial.settled();
  let release!: (raw: string) => void;
  const cache = createChatSessionCache(owner, undefined, Date.now, {
    ...disk.open(owner),
    load: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  cache.direct.delete("revoked");
  cache.direct.set("live", { ...history, messages: [] });
  release(disk.rows.get(owner)!);
  await cache.ready;
  assert.equal(cache.direct.get("revoked"), undefined);
  assert.equal(cache.direct.get("live")?.messages.length, 0);
  assert.equal(cache.direct.get("old")?.messages.length, 1);
  cache.clear();
  await cache.settled();
  assert.equal(disk.rows.get(owner), undefined);
});

test("disabled, malformed and quota-limited persistent storage leave chat usable in memory", async () => {
  const owner = chatDiskOwner(context);
  for (const load of [
    async () => {
      throw Error("blocked");
    },
    async () => "malformed",
  ]) {
    const cache = createChatSessionCache(owner, undefined, Date.now, {
      load,
      save: async () => {
        throw Error("quota");
      },
      remove: async () => {},
    });
    await cache.ready;
    cache.direct.set("s", history);
    cache.flush();
    await cache.settled();
    assert.ok(cache.direct.get("s"));
  }
});

test("scroll-frame position updates stay in memory and coalesce before persisting a transcript", async () => {
  const owner = chatDiskOwner(context),
    disk = diskStore();
  let writes = 0;
  const backend = disk.open(owner);
  const cache = createChatSessionCache(owner, undefined, Date.now, {
    ...backend,
    save: async (value) => {
      writes++;
      await backend.save(value);
    },
  });
  await cache.ready;
  cache.direct.set("s", history);
  await cache.settled();
  assert.equal(writes, 1);
  for (let i = 0; i < 60; i++) {
    cache.positions.set("s", { following: false, offset: i, scrollTop: i });
    await Promise.resolve();
  }
  assert.equal(cache.positions.get("s")?.scrollTop, 59);
  assert.equal(writes, 1);
  cache.flush();
  await cache.settled();
  assert.equal(writes, 2);
  cache.release();
});
