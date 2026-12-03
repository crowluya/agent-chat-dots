import test from "node:test";
import assert from "node:assert/strict";
import {
  createChatSessionCache,
  rememberedChatPath,
} from "../src/chat-session-cache.ts";
import type { ChatSession, Group } from "../src/api.ts";

test("chat module remounts reuse the same bounded session data; another authenticated owner starts empty", () => {
  const owner = createChatSessionCache();
  owner.direct.set("direct", { messages: [], cursors: {} });
  owner.groups.set("list", [{ id: "room" }] as Group[]);
  owner.sessions.set("list", [{ id: "session" }] as ChatSession[]);
  owner.positions.set("direct", {
    following: false,
    anchor: "message",
    offset: -20,
    scrollTop: 120,
  });
  owner.reads.set("session", "last-read");
  owner.lastPath = "/chat/direct/session";
  // Remounting a route uses its session owner's store, not a new chat store.
  assert.equal(rememberedChatPath(owner), "/chat/direct/session");
  assert.equal(owner.positions.get("direct")?.anchor, "message");
  assert.equal(owner.reads.get("session"), "last-read");
  const next = createChatSessionCache();
  assert.equal(next.direct.get("direct"), undefined);
  assert.equal(next.positions.get("direct"), undefined);
  assert.equal(next.reads.get("session"), undefined);
  assert.equal(rememberedChatPath(next), "/chat");
  owner.clear();
  assert.equal(owner.sessions.get("list"), undefined);
  assert.equal(owner.groups.get("list"), undefined);
  assert.equal(owner.direct.get("direct"), undefined);
  assert.equal(owner.positions.get("direct"), undefined);
  assert.equal(owner.reads.get("session"), undefined);
  assert.equal(rememberedChatPath(owner), "/chat");
});

test("desktop returns only to an existing direct or group conversation, never a removed or foreign route", () => {
  const cache = createChatSessionCache();
  cache.groups.set("list", [{ id: "room" }] as Group[]);
  cache.lastPath = "/chat/groups/room";
  assert.equal(rememberedChatPath(cache), cache.lastPath);
  cache.groups.set("list", []);
  assert.equal(rememberedChatPath(cache), "/chat");
  cache.lastPath = "/workspace/issues/room";
  assert.equal(rememberedChatPath(cache), "/chat");
});

function tabStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}
const identity = JSON.stringify({
  connectionId: "backend",
  principalId: "user",
  scopeId: "workspace",
  generation: "login",
});
const recent = {
  messages: [
    {
      id: "message",
      chat_session_id: "session",
      role: "assistant",
      content: "recent history",
      created_at: "2026-11-05",
    },
  ],
  cursors: {},
} as const;

test("a verified tab reload restores recent history after more than five minutes, preserving the original expiry", () => {
  const storage = tabStorage();
  let now = 0;
  const first = createChatSessionCache(identity, storage, () => now);
  first.direct.set("session", structuredClone(recent) as any);
  first.sessions.set("list", [
    { id: "session", title: "Session" },
  ] as ChatSession[]);
  first.flush();
  now = 6 * 60_000;
  const reload = createChatSessionCache(identity, storage, () => now);
  assert.equal(
    reload.direct.get("session")?.messages[0].content,
    "recent history",
  );
  assert.equal(reload.sessions.get("list")?.[0].id, "session");
  reload.flush();
  now = 24 * 60 * 60_000;
  assert.equal(
    createChatSessionCache(identity, storage, () => now).direct.get("session"),
    undefined,
  );
});

test("connection, principal, workspace and login generation isolate tab previews; logout cannot erase a new owner's data", async () => {
  const storage = tabStorage();
  const first = createChatSessionCache(identity, storage);
  first.direct.set("session", structuredClone(recent) as any);
  first.flush();
  const context = JSON.parse(identity);
  for (const field of Object.keys(context)) {
    const other = JSON.stringify({ ...context, [field]: "other" });
    assert.equal(
      createChatSessionCache(other, storage).direct.get("session"),
      undefined,
    );
  }
  assert.equal(
    createChatSessionCache("", storage).direct.get("session"),
    undefined,
  );
  const next = createChatSessionCache("new-login", storage);
  next.direct.set("session", structuredClone(recent) as any);
  next.flush();
  first.clear();
  await Promise.resolve();
  assert.equal(
    createChatSessionCache("new-login", storage).direct.get("session")?.messages
      .length,
    1,
  );
  next.clear();
  assert.equal(storage.getItem("acs-chat-preview:v1"), null);
});

test("revocation deletes the disk preview immediately; corrupt/full storage never prevents in-memory chat", async () => {
  const storage = tabStorage();
  const cache = createChatSessionCache(identity, storage);
  cache.direct.set("session", structuredClone(recent) as any);
  cache.flush();
  cache.direct.delete("session");
  assert.equal(
    createChatSessionCache(identity, storage).direct.get("session"),
    undefined,
  );
  storage.setItem("acs-chat-preview:v1", "corrupt JSON");
  assert.doesNotThrow(() => createChatSessionCache(identity, storage));
  storage.setItem(
    "acs-chat-preview:v1",
    JSON.stringify({
      owner: identity,
      caches: {
        direct: [
          ["bad", { at: Date.now(), value: { messages: {}, cursors: {} } }],
        ],
      },
    }),
  );
  assert.equal(
    createChatSessionCache(identity, storage).direct.get("bad"),
    undefined,
  );
  const full = createChatSessionCache(identity, {
    ...storage,
    setItem() {
      throw Error("quota");
    },
  });
  full.direct.set("session", structuredClone(recent) as any);
  await Promise.resolve();
  assert.equal(full.direct.get("session")?.messages.length, 1);
});

test("tab preview evicts oldest large rooms without removing unrelated drafts", () => {
  const storage = tabStorage();
  storage.setItem("draft", "keep");
  let now = 0;
  const cache = createChatSessionCache(identity, storage, () => now);
  for (let i = 0; i < 8; i++) {
    now++;
    const row = structuredClone(recent) as any;
    row.messages[0].content = "x".repeat(300_000);
    cache.direct.set(String(i), row);
  }
  cache.flush();
  assert.ok(storage.getItem("acs-chat-preview:v1")!.length <= 1024 * 1024);
  const reload = createChatSessionCache(identity, storage, () => now);
  assert.equal(reload.direct.get("0"), undefined);
  assert.equal(reload.direct.get("7")?.messages.length, 1);
  assert.equal(storage.getItem("draft"), "keep");
});
