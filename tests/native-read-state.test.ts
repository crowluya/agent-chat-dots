import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyNativeRead,
  beginNativeRead,
  failNativeRead,
  type NativeReadState,
} from "../src/native-read-state.ts";
function settled<T>(identity: string, data: T): NativeReadState<T> {
  return {
    ...emptyNativeRead(identity, data),
    data,
    loading: false,
    hasData: true,
    settled: true,
  };
}

test("initial details load once; repeated polls retain both populated and successfully empty content", () => {
  for (const data of [[], ["skill", "tool"]]) {
    const first = beginNativeRead(emptyNativeRead("a", []), "a", []);
    assert.equal(first.loading, true);
    const ready = settled("a", data),
      poll = beginNativeRead(ready, "a", []);
    assert.equal(poll.loading, false);
    assert.equal(poll.refreshing, true);
    assert.strictEqual(poll.data, data);
  }
});
test("transient refresh failures keep visible cards and a stable error until successful revalidation", () => {
  const data = ["squad"];
  const failed = failNativeRead(settled("a", data), "a", [], "offline", 503);
  assert.strictEqual(failed.data, data);
  assert.equal(failed.stale, true);
  assert.equal(failed.errorStatus, 503);
  assert.notEqual(failed.accessDenied, true);
  const retry = beginNativeRead(failed, "a", []);
  assert.equal(retry.loading, false);
  assert.equal(retry.error, "offline");
  assert.strictEqual(retry.data, data);
});
test("revoked access and removed resources clear stale details instead of retaining private cards", () => {
  for (const code of [401, 403, 404, 410]) {
    const failed = failNativeRead(
      settled("a", ["private"]),
      "a",
      [],
      "denied",
      code,
    );
    assert.deepEqual(failed.data, []);
    assert.equal(failed.hasData, false);
    assert.equal(failed.errorStatus, code);
    assert.equal(failed.accessDenied, true);
    assert.equal(
      failNativeRead(failed, "a", [], "offline", 503).accessDenied,
      true,
    );
    assert.equal(failed.stale, false);
    assert.equal(beginNativeRead(failed, "a", []).loading, false);
  }
});
test("switching user, workspace or resource identity never renders the previous details", () => {
  for (const identity of [
    "user-b:workspace-a:agent-a",
    "user-a:workspace-b:agent-a",
    "user-a:workspace-a:agent-b",
  ]) {
    const previous = settled("user-a:workspace-a:agent-a", ["private"]);
    assert.deepEqual(beginNativeRead(previous, identity, []).data, []);
    assert.equal(beginNativeRead(previous, identity, []).loading, true);
    assert.deepEqual(
      failNativeRead(previous, identity, [], "offline").data,
      [],
    );
  }
});
test("a failed initial read remains an error while polling instead of flashing back to loading", () => {
  const error = failNativeRead(
    emptyNativeRead("a", []),
    "a",
    [],
    "unavailable",
    500,
  );
  const retry = beginNativeRead(error, "a", []);
  assert.equal(retry.loading, false);
  assert.equal(retry.refreshing, true);
  assert.equal(retry.error, "unavailable");
  assert.equal(retry.hasData, false);
});

test("partial squad refresh retains only transient failures and drops removed or inaccessible rosters", async () => {
  const { reconcileSquads } = await import("../src/group-squads-model.ts");
  const previous = {
    squads: ["a", "b", "c", "d"].map((id) => ({
      id,
      name: id,
      members: [{ member_id: "agent", member_type: "agent" }],
    })),
    project_squads: { p: ["a", "b", "c", "d"] },
  };
  const incoming = {
    squads: [
      { id: "a", error: "offline", error_status: 503 },
      { id: "b", error: "denied", error_status: 403 },
      { id: "c", error: "missing", error_status: 404 },
    ],
    project_squads: {},
  };
  const result = reconcileSquads(previous, incoming);
  assert.equal(result.squads[0].members?.length, 1);
  assert.equal(result.squads[0].stale, true);
  assert.equal(result.squads[1].members, undefined);
  assert.equal(result.squads[2].members, undefined);
  assert.equal(
    result.squads.some((s) => s.id === "d"),
    false,
  );
  assert.equal(reconcileSquads(result, incoming).squads[0].members?.length, 1);
  assert.deepEqual(
    reconcileSquads(result, {
      squads: [{ id: "a", name: "new", members: [] }],
      project_squads: {},
    }).squads[0],
    { id: "a", name: "new", members: [] },
  );
});
