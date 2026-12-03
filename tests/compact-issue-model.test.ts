import test from "node:test";
import assert from "node:assert/strict";
import { compactIssueActivity } from "../src/compact-issue-model.ts";
import type { Issue } from "../src/api.ts";
const issue = {
  id: "one",
  status: "todo",
  assignee_type: "agent",
  assignee_id: "assigned",
} as Issue;
const running = {
  id: "task",
  issue_id: "one",
  agent_id: "worker",
  status: "running",
};
test("Issue activity uses the actual scoped task owner rather than assignment or unrelated work", () => {
  assert.deepEqual(compactIssueActivity(issue, [running]), {
    blocked: false,
    working: true,
    agents: ["worker"],
    workers: ["worker"],
  });
  for (const status of [
    "queued",
    "pending",
    "completed",
    "failed",
    "cancelled",
    "unknown",
  ])
    assert.deepEqual(compactIssueActivity(issue, [{ ...running, status }]), {
      blocked: false,
      working: false,
      agents: ["assigned"],
      workers: [],
    });
  assert.equal(
    compactIssueActivity(issue, [{ ...running, issue_id: "another" }]).working,
    false,
  );
  assert.deepEqual(
    compactIssueActivity(issue, [running, { ...running, id: "other" }]).workers,
    ["worker"],
  );
  assert.deepEqual(
    compactIssueActivity({ ...issue, assignee_type: "member" }, []).agents,
    [],
  );
});
test("blocked styling coexists with actual execution; completion and failed revalidation stop Agent animation", () => {
  assert.equal(
    compactIssueActivity({ ...issue, status: "blocked" }, [running]).blocked,
    true,
  );
  assert.equal(
    compactIssueActivity({ ...issue, status: "blocked" }, [running]).working,
    true,
  );
  for (const status of ["done", "cancelled"])
    assert.deepEqual(
      compactIssueActivity({ ...issue, status }, [running]).workers,
      [],
    );
  assert.equal(
    compactIssueActivity({ ...issue, status: "in_progress" }, [], true, false)
      .working,
    false,
  );
  assert.equal(
    compactIssueActivity(
      { ...issue, status: "in_progress" },
      [running],
      false,
      true,
    ).working,
    false,
  );
  assert.deepEqual(
    compactIssueActivity(issue, [running], true, false).workers,
    [],
  );
});
test("in-progress Issues animate only while a current scoped Agent task is executing", () => {
  const inProgress = { ...issue, status: "in_progress" };
  // SID-565: assignment and workflow status remain after execution has stopped.
  for (const tasks of [
    [],
    ...[
      "queued",
      "pending",
      "dispatched",
      "waiting_local_directory",
      "completed",
      "failed",
      "cancelled",
      "unknown",
    ].map((status) => [{ ...running, status }]),
    [{ ...running, issue_id: "another" }],
    [{ ...running, agent_id: "" }],
  ]) {
    const activity = compactIssueActivity(inProgress, tasks);
    assert.equal(activity.working, false);
    assert.deepEqual(activity.workers, []);
    assert.deepEqual(activity.agents, ["assigned"]);
  }
  for (const status of ["running", "in_progress"]) {
    assert.equal(
      compactIssueActivity(inProgress, [{ ...running, status }]).working,
      true,
    );
    assert.equal(
      compactIssueActivity(inProgress, [{ ...running, status }], true, false)
        .working,
      false,
    );
  }
  // Polling an ended/removed task must stop the effect without changing Issue status.
  assert.equal(compactIssueActivity(inProgress, [running]).working, true);
  assert.equal(
    compactIssueActivity(inProgress, [{ ...running, status: "completed" }])
      .working,
    false,
  );
  assert.equal(compactIssueActivity(inProgress, []).working, false);
});
