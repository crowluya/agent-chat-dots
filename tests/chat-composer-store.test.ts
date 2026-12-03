import test from "node:test";
import assert from "node:assert/strict";
import { createChatSessionCache } from "../src/chat-session-cache.ts";
import { createChatComposerStore } from "../src/chat-composer-store.ts";
const key = (id: string, owner = "user", generation = "login") =>
  JSON.stringify([
    "connection",
    owner,
    "workspace",
    generation,
    "composer-group",
    id,
  ]);
const initial = () => ({
  text: "submitted",
  files: [] as { id: string }[],
  quote: null as null | { id: string },
  recipient: "agent",
  project: "project",
  topic: "",
  preparation: "",
  queueDraft: null,
});
function storage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (k: string) => values.get(k) || null,
    setItem: (k: string, v: string) => {
      values.set(k, v);
    },
    removeItem: (k: string) => {
      values.delete(k);
    },
  };
}
const clear = (
  draft: ReturnType<typeof initial>,
  _old: unknown,
  unchanged: boolean,
) => (unchanged ? { ...draft, text: "" } : draft);
function harness() {
  const disk = storage(),
    store = createChatComposerStore(disk),
    saved = new Map<string, unknown>();
  const open = (id: string, owner = "user", gen = "login") => {
    const k = key(id, owner, gen);
    store.open(k, initial, (d) => saved.set(k, d));
    return k;
  };
  return { store, disk, saved, open };
}

test("one submission per room; delayed A completion never releases B or changes B draft", async () => {
  const h = harness(),
    a = h.open("a"),
    b = h.open("b");
  const first = h.store.begin(a, { content: "A" })!,
    second = h.store.begin(b, { content: "B" })!;
  assert.equal(h.store.begin(a, { content: "duplicate" }), undefined);
  let finish!: () => void;
  const pending = new Promise<void>((r) => {
    finish = r;
  }).then(() => h.store.acknowledge(a, first, clear));
  h.store.edit<ReturnType<typeof initial>>(b, (d) => ({ ...d, text: "new B" }));
  finish();
  await pending;
  assert.equal(h.store.get(a).draft.text, "");
  assert.equal(h.store.get(b).draft.text, "new B");
  assert.equal(h.store.get(b).attempt?.id, second.id);
});
test("text ABA, quote and routing edits all advance draft revision before ACK and survive it", () => {
  const h = harness(),
    a = h.open("a"),
    attempt = h.store.begin(a, { content: "submitted" })!;
  h.store.edit<ReturnType<typeof initial>>(a, (d) => ({ ...d, text: "" }));
  h.store.edit<ReturnType<typeof initial>>(a, (d) => ({
    ...d,
    text: "submitted",
  }));
  h.store.edit<ReturnType<typeof initial>>(a, (d) => ({
    ...d,
    quote: { id: "new-quote" },
    recipient: "other",
    project: "other-project",
  }));
  h.store.acknowledge(a, attempt, clear);
  assert.equal(h.store.get(a).draft.text, "submitted");
  assert.equal(h.store.get(a).draft.quote.id, "new-quote");
  assert.equal(h.store.get(a).draft.recipient, "other");
});
test("navigation and remount retain the authoritative draft and submission; old finally cannot settle a newer operation", () => {
  const h = harness(),
    a = h.open("a"),
    first = h.store.begin(a, { content: "submitted" })!;
  h.store.open(
    a,
    () => ({ ...initial(), text: "stale component" }),
    (d) => h.saved.set(a, d),
  );
  assert.equal(h.store.begin(a, {}), undefined);
  h.store.edit<ReturnType<typeof initial>>(a, (d) => ({
    ...d,
    text: "edited while away",
  }));
  h.store.acknowledge(a, first, clear);
  const next = h.store.begin(a, { content: "next" })!;
  assert.equal(h.store.fail(a, first, "late", true), false);
  assert.equal(h.store.acknowledge(a, first, clear), false);
  assert.equal(h.store.get(a).attempt?.id, next.id);
});
test("restoring a pending submission after reload yields uncertain; retry preserves original ID, payload and snapshot", () => {
  const h = harness(),
    a = h.open("a"),
    attempt = h.store.begin(a, {
      content: "submitted",
      attachment_ids: ["old"],
    })!;
  h.store.prepare(a, attempt, {
    content: "canonical submission",
    attachment_ids: ["old"],
  });
  h.store.edit<ReturnType<typeof initial>>(a, (d) => ({
    ...d,
    text: "next draft",
  }));
  const reload = createChatComposerStore(h.disk);
  reload.open(a, initial, () => {});
  assert.equal(reload.get(a).attempt?.phase, "uncertain");
  assert.equal(reload.begin(a, { content: "must not send" }), undefined);
  const retry = reload.retry(a)!;
  assert.equal(retry.id, attempt.id);
  assert.equal(retry.payload.content, "canonical submission");
  assert.equal(retry.snapshot.text, "submitted");
  reload.acknowledge(a, retry, clear);
  assert.equal(reload.get(a).draft.text, "next draft");
});
test("known rejection and uncertain failure keep newer drafts; uncertain text edits never lift sending protection", () => {
  const h = harness(),
    a = h.open("a"),
    first = h.store.begin(a, { content: "submitted" })!;
  h.store.edit<ReturnType<typeof initial>>(a, (d) => ({
    ...d,
    text: "new draft",
  }));
  h.store.fail(a, first, "timeout", true);
  assert.equal(h.store.get(a).draft.text, "new draft");
  h.store.edit<ReturnType<typeof initial>>(a, (d) => ({
    ...d,
    text: "another",
  }));
  assert.equal(h.store.begin(a, {}), undefined);
  const retry = h.store.retry(a)!;
  h.store.fail(a, retry, "forbidden", false);
  assert.equal(h.store.get(a).attempt, null);
  assert.equal(h.store.get(a).draft.text, "another");
});
test("IME composition prevents dispatch and defers ACK cleanup until composition ends with a new revision", () => {
  const h = harness(),
    a = h.open("a"),
    attempt = h.store.begin(a, { content: "submitted" })!;
  h.store.composition(a, true);
  assert.equal(h.store.begin(a, {}), undefined);
  h.store.acknowledge(a, attempt, clear);
  assert.equal(h.store.get(a).attempt?.id, attempt.id);
  assert.equal(h.store.get(a).draft.text, "submitted");
  h.store.edit<ReturnType<typeof initial>>(a, (d) => ({
    ...d,
    text: "中文候选完成",
  }));
  h.store.composition(a, false);
  assert.equal(h.store.get(a).attempt, null);
  assert.equal(h.store.get(a).draft.text, "中文候选完成");
});
test("room revocation, owner changes and disposal fence late ACKs without reviving purged data", () => {
  const h = harness(),
    a = h.open("a"),
    other = h.open("a", "other"),
    generation = h.open("a", "user", "new-login");
  const attempt = h.store.begin(a, {})!;
  assert(h.store.begin(other, {}));
  assert(h.store.begin(generation, {}));
  h.store.invalidate(a);
  assert.equal(h.store.acknowledge(a, attempt, clear), false);
  assert.equal(h.store.begin(a, {}), undefined);
  h.store.allow(a);
  const next = h.store.begin(a, {})!;
  h.store.dispose();
  assert.equal(h.store.acknowledge(a, next, clear), false);
});
test("a temporary resource failure can clear submission rights while local editing continues and revalidation recovers", () => {
  const h = harness(),
    a = h.open("a");
  h.store.begin(a, {});
  h.store.clear();
  h.store.edit<ReturnType<typeof initial>>(a, (d) => ({
    ...d,
    text: "offline draft",
  }));
  assert.equal(h.store.get(a).draft.text, "offline draft");
  assert.equal(h.store.begin(a, {}), undefined);
  h.store.allow(a);
  assert(h.store.begin(a, {}));
});
test("subscriptions are per room; draft state is saved before listeners observe it", () => {
  const h = harness(),
    a = h.open("a"),
    b = h.open("b");
  let calls = 0;
  h.store.subscribe(a, () => {
    calls++;
    assert.deepEqual(h.saved.get(a), h.store.get(a).draft);
  });
  h.store.edit<ReturnType<typeof initial>>(b, (d) => ({ ...d, text: "B" }));
  assert.equal(calls, 0);
  h.store.edit<ReturnType<typeof initial>>(a, (d) => ({ ...d, text: "A" }));
  assert.equal(calls, 1);
});

test("retiring an uncertain submission never leaves its possibly-bound attachments marked deletable", () => {
  const h = harness(),
    a = h.open("a");
  h.store.edit<ReturnType<typeof initial>>(a, (d) => ({
    ...d,
    files: [{ id: "photo", owned: true } as any],
  }));
  const attempt = h.store.begin(a, { attachment_ids: ["photo"] })!;
  h.store.fail(a, attempt, "lost ACK", true);
  h.store.clearAttempt(a);
  assert.equal(h.store.get(a).draft.files[0].owned, false);
});

test("the session cache restores an unresolved submission through its supplied owner storage, without relying on browser globals", () => {
  const disk = storage(),
    first = createChatSessionCache("owner", disk),
    room = key("a");
  first.composers.open(room, initial, () => {});
  first.composers.begin(room, { content: "unconfirmed" });
  const restored = createChatSessionCache("owner", disk);
  restored.composers.open(room, initial, () => {});
  assert.equal(restored.composers.get(room).attempt?.phase, "uncertain");
  assert.equal(
    restored.composers.get(room).attempt?.payload.content,
    "unconfirmed",
  );
});
