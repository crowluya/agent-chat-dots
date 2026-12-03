import test from "node:test";
import assert from "node:assert/strict";
import { boundStorageKey, storageKey } from "../src/bound-storage.ts";
import {
  installSession,
  installLegacyStorageBinding,
} from "../src/browser-session.ts";

const context = {
  connectionId: "original",
  principalId: "user",
  scopeId: "workspace",
  generation: "generation-one",
};
function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    data,
  };
}
test("old drafts are copied only under an explicitly bound original connection, never deleted or shared", () => {
  const storage = memory();
  const legacy = "acs-live-drafts:user:workspace";
  storage.setItem(
    legacy,
    JSON.stringify({ "session:same-id": "private old draft" }),
  );
  installSession(context);
  const unbound = boundStorageKey(storage, context, "drafts", legacy);
  assert.equal(storage.getItem(unbound), null);
  installLegacyStorageBinding("original");
  const owned = boundStorageKey(storage, context, "drafts", legacy);
  assert.equal(storage.getItem(owned), storage.getItem(legacy));
  storage.setItem(owned, "new draft");
  boundStorageKey(storage, context, "drafts", legacy);
  assert.equal(storage.getItem(owned), "new draft");
  const other = {
    ...context,
    connectionId: "second",
    generation: "generation-two",
  };
  installSession(other);
  installLegacyStorageBinding("original");
  assert.equal(
    storage.getItem(boundStorageKey(storage, other, "drafts", legacy)),
    null,
  );
  assert.equal(
    storage.getItem(legacy),
    JSON.stringify({ "session:same-id": "private old draft" }),
  );
});
test("draft attachments, quote and queue state keep their native references and persistent keys survive relogin", () => {
  const storage = memory();
  installSession(context);
  installLegacyStorageBinding("original");
  const legacy = "issue-group-draft:user:workspace:group";
  storage.setItem(legacy, "draft text");
  storage.setItem(legacy + ":attachments", '[{"id":"same-native-id"}]');
  storage.setItem(legacy + ":quote", '{"id":"same-message"}');
  const key = boundStorageKey(
    storage,
    context,
    "group-draft",
    legacy,
    "group",
    [":attachments", ":quote"],
  );
  assert.equal(
    storage.getItem(key + ":attachments"),
    '[{"id":"same-native-id"}]',
  );
  assert.equal(storage.getItem(key + ":quote"), '{"id":"same-message"}');
  const next = { ...context, generation: "new-login" };
  installSession(next);
  assert.equal(storageKey(next, "group-draft", "group"), key);
  assert.equal(storage.getItem(key), "draft text");
});
test("ambiguous opaque legacy IDs are quarantined and a full store leaves the source intact", () => {
  const storage = memory();
  storage.setItem("old", "source");
  const opaque = { ...context, principalId: "user:other" };
  installSession(opaque);
  installLegacyStorageBinding("original");
  assert.equal(
    storage.getItem(boundStorageKey(storage, opaque, "draft", "old")),
    null,
  );
  installSession(context);
  installLegacyStorageBinding("original");
  const full = {
    ...storage,
    setItem: () => {
      throw Error("full");
    },
  };
  assert.doesNotThrow(() => boundStorageKey(full, context, "draft", "old"));
  assert.equal(storage.getItem("old"), "source");
  assert.notEqual(
    storageKey({ ...context, principalId: "a:b", scopeId: "c" }, "draft"),
    storageKey({ ...context, principalId: "a", scopeId: "b:c" }, "draft"),
  );
});
