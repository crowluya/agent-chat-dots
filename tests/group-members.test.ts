import test from "node:test";
import assert from "node:assert/strict";
import type { Agent } from "../src/api.ts";
import { searchGroupAgents, toggleGroupMember } from "../src/group-members.ts";

test("removing the captain requires an explicit replacement, even when more members are added", () => {
  const next = toggleGroupMember({ agentIDs: ["a", "b"], captainID: "a" }, "a");
  assert.deepEqual(next, { agentIDs: ["b"], captainID: "" });
  assert.deepEqual(toggleGroupMember(next, "c"), {
    agentIDs: ["b", "c"],
    captainID: "",
  });
  assert.deepEqual(toggleGroupMember(next, "b"), {
    agentIDs: [],
    captainID: "",
  });
  assert.deepEqual(toggleGroupMember({ agentIDs: [], captainID: "" }, "c"), {
    agentIDs: ["c"],
    captainID: "c",
  });
});

test("a full group allows removal but cannot add a 31st or duplicate member", () => {
  const full = {
    agentIDs: Array.from({ length: 30 }, (_, i) => String(i)),
    captainID: "0",
  };
  assert.deepEqual(toggleGroupMember(full, "new"), full);
  const removed = toggleGroupMember(full, "1");
  assert.equal(removed.agentIDs.length, 29);
  assert.equal(removed.captainID, "0");
  assert.equal(toggleGroupMember(removed, "new").agentIDs.length, 30);
});

test("agent search includes models, tolerates empty descriptions, excludes archived entries", () => {
  const agents = [
    { id: "a", name: "Research", model: "GPT-6", description: "资料整理" },
    { id: "b", name: "Writer", model: "Other", description: null },
    { id: "c", name: "Archived", model: "GPT-6", archived_at: "2026-01-01" },
  ] as unknown as Agent[];
  assert.deepEqual(
    searchGroupAgents(agents, " gPt-6 ").map((a) => a.id),
    ["a"],
  );
  assert.deepEqual(
    searchGroupAgents(agents, "资料").map((a) => a.id),
    ["a"],
  );
  assert.deepEqual(
    searchGroupAgents(agents, "writer").map((a) => a.id),
    ["b"],
  );
  assert.deepEqual(
    searchGroupAgents(agents, " ").map((a) => a.id),
    ["a", "b"],
  );
});
