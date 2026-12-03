import { test } from "node:test";
import assert from "node:assert/strict";
import { issueReferences } from "../src/chat-model.ts";
import { replyIssueReferences } from "../src/chat-reply-model.ts";
import {
  resolveIssueReference,
  uniqueIssueReferences,
} from "../src/issue-reference-model.ts";

const issue = {
  id: "01a18aee-bda0-788b-8833-729b68e63ea2",
  identifier: "SID-822",
};
test("decorated links and plain issue keys resolve to one real issue in saved and streamed replies", () => {
  const text = `已创建 **SID-822**。查看 [美化任务](mention://issue/${issue.id})。`;
  const refs = issueReferences(text);
  assert.deepEqual(refs, [issue.identifier, issue.id]);
  const aliases = resolveIssueReference({}, issue.identifier, issue);
  assert.deepEqual(uniqueIssueReferences(refs, aliases), [issue.identifier]);
  assert.deepEqual(
    uniqueIssueReferences(replyIssueReferences([], text), aliases),
    [issue.identifier],
  );
  assert.deepEqual(
    uniqueIssueReferences(
      replyIssueReferences([
        { task_id: "t", seq: 1, type: "text", content: "已创建 SID-" },
        {
          task_id: "t",
          seq: 2,
          type: "text",
          content: `822。[任务](mention://issue/${issue.id})。`,
        },
      ]),
      aliases,
    ),
    [issue.identifier],
  );
});

test("UUID-first resolution, case differences and repeated polls preserve order without extra state updates", () => {
  const aliases = resolveIssueReference({}, issue.id.toUpperCase(), issue);
  const refs = [issue.id.toUpperCase(), issue.identifier, "sid-822", "SID-823"];
  assert.deepEqual(uniqueIssueReferences(refs, aliases), [refs[0], "SID-823"]);
  assert.equal(
    resolveIssueReference(aliases, issue.identifier, issue),
    aliases,
  );
  assert.deepEqual(uniqueIssueReferences(["SID-823", ...refs], aliases), [
    "SID-823",
    refs[0],
  ]);
});

test("unresolved or different issues remain separate even when their titles match", () => {
  const refs = [issue.identifier, issue.id, "SID-823"];
  assert.deepEqual(uniqueIssueReferences(refs), refs);
  const aliases = resolveIssueReference({}, issue.identifier, issue);
  const next = resolveIssueReference(aliases, "SID-823", {
    id: "11111111-1111-4111-8111-111111111111",
    identifier: "SID-823",
  });
  assert.deepEqual(uniqueIssueReferences(refs, next), [
    issue.identifier,
    "SID-823",
  ]);
  // A new account/workspace starts with no inferred aliases.
  assert.deepEqual(uniqueIssueReferences(refs, {}), refs);
});
