import test from "node:test";
import assert from "node:assert/strict";
import {
  createReadingStore,
  emptyReadingState,
} from "../src/preview-reading-state.ts";
import { storageKey } from "../src/bound-storage.ts";
function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => {
      values.set(k, v);
    },
  };
}
test("reading state survives a fresh store; each file, pane and content version is independent", () => {
  const disk = storage(),
    store = createReadingStore(disk, "account-workspace");
  store.write("md", {
    ...emptyReadingState("v1"),
    source: true,
    positions: { preview: { x: 0, y: 1500 }, source: { x: 240, y: 600 } },
  });
  store.write("image", {
    ...emptyReadingState("v2"),
    originalSize: true,
    positions: { image: { x: 400, y: 250 } },
  });
  const reopened = createReadingStore(disk, "account-workspace");
  assert.equal(reopened.read("md", "v1").positions.preview?.y, 1500);
  assert.equal(reopened.read("md", "v1").positions.source?.x, 240);
  assert.equal(reopened.read("md", "v1").source, true);
  assert.equal(reopened.read("image", "v2").originalSize, true);
  assert.deepEqual(
    reopened.read("md", "changed"),
    emptyReadingState("changed"),
  );
  const copy = reopened.read("md", "v1");
  copy.positions.preview!.y = 0;
  assert.equal(reopened.read("md", "v1").positions.preview?.y, 1500);
});
test("connection, account and workspace storage boundaries prevent unrelated state adoption", () => {
  const disk = storage(),
    context = {
      connectionId: "a",
      principalId: "owner",
      scopeId: "workspace",
      generation: "one",
    };
  const key = storageKey(context, "preview-reading-v1");
  createReadingStore(disk, key).write("file", {
    ...emptyReadingState("v"),
    positions: { preview: { x: 0, y: 99 } },
  });
  for (const other of [
    { ...context, connectionId: "b" },
    { ...context, principalId: "other" },
    { ...context, scopeId: "other" },
  ])
    assert.deepEqual(
      createReadingStore(disk, storageKey(other, "preview-reading-v1")).read(
        "file",
        "v",
      ),
      emptyReadingState("v"),
    );
  assert.equal(
    createReadingStore(
      disk,
      storageKey({ ...context, generation: "new-login" }, "preview-reading-v1"),
    ).read("file", "v").positions.preview?.y,
    99,
  );
});
test("bounded state preserves other tabs' files and evicts the oldest entry", () => {
  const disk = storage(),
    first = createReadingStore(disk, "k"),
    second = createReadingStore(disk, "k");
  first.write("first", emptyReadingState("v"));
  second.write("second", { ...emptyReadingState("v"), source: true });
  first.write("third", emptyReadingState("v"));
  assert.equal(first.read("second", "v").source, true);
  for (let i = 0; i < 200; i++)
    first.write(`file-${i}`, { ...emptyReadingState("v"), source: true });
  assert.equal(JSON.parse(disk.getItem("k")!).entries.length, 200);
  assert.equal(first.read("first", "v").source, false);
  assert.equal(first.read("file-199", "v").source, true);
  const longVersion = "v".repeat(4000);
  for (let i = 0; i < 100; i++)
    first.write(`${"path".repeat(950)}-${i}`, {
      ...emptyReadingState(longVersion),
      source: true,
    });
  assert.ok(disk.getItem("k")!.length <= 512 * 1024);
  assert.equal(
    createReadingStore(disk, "k").read(`${"path".repeat(950)}-99`, longVersion)
      .source,
    true,
  );
});
test("corrupt/untrusted storage cannot inject content or nonfinite coordinates", () => {
  const disk = storage();
  disk.setItem("k", "{broken");
  assert.deepEqual(
    createReadingStore(disk, "k").read("f", "v"),
    emptyReadingState("v"),
  );
  disk.setItem(
    "k",
    JSON.stringify({
      schema: 1,
      entries: [
        [
          "f",
          {
            version: "v",
            source: "yes",
            positions: {
              preview: { x: -10, y: 1e200 },
              source: { x: "100", y: null },
            },
            token: "secret",
            html: "<script>unsafe</script>",
          },
        ],
      ],
    }),
  );
  const store = createReadingStore(disk, "k"),
    state = store.read("f", "v");
  assert.equal(state.source, false);
  assert.deepEqual(state.positions.preview, { x: 0, y: 100_000_000 });
  assert.deepEqual(state.positions.source, { x: 0, y: 0 });
  store.write("f", state);
  assert.doesNotMatch(disk.getItem("k")!, /secret|script|html|token/);
});
test("disabled browser storage remains usable in memory", () => {
  const store = createReadingStore(
    {
      getItem() {
        throw Error("disabled");
      },
      setItem() {
        throw Error("quota");
      },
    },
    "k",
  );
  store.write("f", { ...emptyReadingState("v"), source: true });
  assert.equal(store.read("f", "v").source, true);
});
