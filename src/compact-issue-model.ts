import type { Issue } from "./api.ts";
import { isActiveRun } from "./tool-activity.ts";
export interface IssueTask {
  id: string;
  agent_id: string;
  issue_id?: string;
  status: string;
}
// An Agent's global busy flag is not evidence that it is working on this Issue.
export function compactIssueActivity(
  issue: Issue,
  tasks: IssueTask[],
  issueFresh = true,
  tasksFresh = true,
) {
  const terminal = ["done", "cancelled"].includes(issue.status);
  const active =
    issueFresh && tasksFresh && !terminal
      ? tasks.filter(
          (t) =>
            (!t.issue_id || t.issue_id === issue.id) &&
            isActiveRun(t.status) &&
            t.agent_id,
        )
      : [];
  const workers = [...new Set(active.map((t) => t.agent_id))];
  return {
    blocked: issue.status === "blocked",
    working: workers.length > 0,
    workers,
    agents: workers.length
      ? workers
      : issue.assignee_type === "agent" && issue.assignee_id
        ? [issue.assignee_id]
        : [],
  };
}
