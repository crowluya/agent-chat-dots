import { test } from "node:test";
import assert from "node:assert/strict";
import {
  conversationActivities,
  issueReferences,
  prChecks,
  safeWebURL,
  visibleGroupContent,
  decodeGroupMessage,
  type PullRequest,
} from "../src/chat-model.ts";
import { markdownBlocks } from "../src/markdown.ts";
import type { ChatSession, Group } from "../src/api.ts";
const session = (
  id: string,
  at: string,
  unread: number,
  pinned = false,
): ChatSession => ({
  id,
  workspace_id: "w",
  agent_id: "a",
  creator_id: "u",
  project_id: null,
  title: id,
  status: "active",
  pinned,
  created_at: at,
  updated_at: at,
  has_unread: unread > 0,
  unread_count: unread,
  last_message: { content: id, role: "assistant", created_at: at },
});
const group: Group = {
  id: "g",
  title: "Group",
  agent_ids: ["a"],
  project_ids: [],
  captain_id: "a",
  lanes: { "a:one": "lane1", "a:two": "lane2" },
  created_at: "2026-10-19T00:00:00Z",
  updated_at: "2026-10-19T00:00:00Z",
};
test("empty group previews count Orca members alongside Multica agents", () => {
  const mixed: Group = {
    ...group,
    members: [
      { key: "a", native_id: "a", source: "multica" },
      { key: "orca:bot:b", native_id: "b", source: "orca" },
    ],
  };
  assert.match(conversationActivities([], [mixed], [])[0].summary, /2/);
  assert.match(conversationActivities([], [group], [])[0].summary, /1/);
});
test("unified activity uses real latest lane messages and unread sums without duplicating lanes", () => {
  const a = session("lane1", "2026-10-19T00:02:00Z", 2),
    b = session("lane2", "2026-10-19T00:03:00Z", 3),
    d = session("private", "2026-10-19T00:01:00Z", 1);
  const rows = conversationActivities(
    [a, b, d],
    [group],
    [
      {
        kind: "system",
        id: "tasks",
        title: "Tasks",
        summary: "Notice",
        at: "2026-10-19T00:02:30Z",
        unread: 4,
      },
    ],
  );
  assert.deepEqual(
    rows.map((r) => r.id),
    ["g", "tasks", "private"],
  );
  assert.equal(rows[0].unread, 5);
  assert.equal(rows[0].summary, "lane2");
  b.unread_count = 0;
  a.unread_count = 0;
  assert.equal(conversationActivities([a, b, d], [group], [])[0].unread, 0);
});
test("native private pinning, archive and sub-millisecond activity order survive aggregation", () => {
  const pin = session("pinned", "2026-10-19T00:00:00Z", 0, true),
    a = session("a", "2026-10-19T00:00:01.123456Z", 0),
    b = session("b", "2026-10-19T00:00:01.123457Z", 0),
    arch = session("arch", "2026-10-19T00:00:09Z", 0);
  arch.status = "archived";
  assert.deepEqual(
    conversationActivities([a, b, pin, arch], [], []).map((r) => r.id),
    ["pinned", "b", "a"],
  );
  assert.deepEqual(
    conversationActivities([a, arch], [group], [], true).map((r) => r.id),
    ["arch"],
  );
});
test("reference detection ignores code examples, deduplicates and bounds network expansion", () => {
  assert.deepEqual(
    issueReferences(
      "已创建 [SID-774](mention://issue/11111111-1111-4111-8111-111111111111)，SID-774 已指派。",
    ),
    ["11111111-1111-4111-8111-111111111111"],
  );
  assert.deepEqual(
    issueReferences(
      "SID-8 SID-8 `SID-9`\n```\nSID-10\n```\n[Issue](mention://issue/11111111-1111-4111-8111-111111111111) SID-11 SID-12",
    ),
    ["SID-8", "11111111-1111-4111-8111-111111111111", "SID-11"],
  );
  assert.equal(
    visibleGroupContent(
      "<agent-chat-group-context>\n{}\n</agent-chat-group-context>\n\nHello",
    ),
    "Hello",
  );
});
test("group references retain later batches without eagerly changing private defaults or treating examples as results", () => {
  const text =
    "SID-1 SID-2 SID-3 SID-4 SID-5 SID-6 SID-7 SID-4 `SID-90`\n```\nSID-99\n```";
  assert.deepEqual(issueReferences(text), ["SID-1", "SID-2", "SID-3"]);
  assert.deepEqual(
    issueReferences(text, 100),
    Array.from({ length: 7 }, (_, i) => `SID-${i + 1}`),
  );
});
test("CI does not turn missing, stale or head-mismatched snapshots into success", () => {
  const pr = { provider: "github", checks_rollup: "success" } as PullRequest;
  assert.equal(prChecks(pr), "CI 状态未知");
  assert.equal(prChecks({ ...pr, snapshot_available: true }), "CI 通过");
  assert.equal(
    prChecks({ ...pr, snapshot_available: true, snapshot_stale: true }),
    "CI 快照已过期",
  );
  assert.equal(
    prChecks({ ...pr, snapshot_available: true, checks_rollup: null }),
    "当前快照暂无检查",
  );
  assert.equal(
    prChecks({ provider: "gitlab", checks_conclusion: null } as PullRequest),
    "CI 状态未知",
  );
  assert.equal(safeWebURL("javascript:alert(1)"), null);
  assert.equal(safeWebURL("https://user:secret@example.com"), null);
});
test("Markdown structures headings, nested/task lists, tables and unfinished streaming fences", () => {
  const blocks = markdownBlocks(
    "### Progress\n\n3. first\n   - nested\n4. second\n\n- [x] done\n- [ ] todo\n\n| Name | Value |\n| --- | ---: |\n| A | 1 |\n\n> quoted\n\n```ts\n### literal",
  );
  assert.deepEqual(
    blocks.map((b) => b.type),
    ["heading", "list", "list", "table", "quote", "code"],
  );
  const list = blocks[1];
  assert.equal(list.type, "list");
  if (list.type === "list") {
    assert.equal(list.start, 3);
    assert.equal(list.items.length, 2);
    assert.equal(list.items[0].blocks[1].type, "list");
  }
  const task = blocks[2];
  if (task.type === "list")
    assert.deepEqual(
      task.items.map((i) => i.checked),
      [true, false],
    );
  const code = blocks.at(-1);
  if (code?.type === "code") assert.equal(code.text, "### literal");
});

test("truncated native lane previews never expose the group context envelope", () => {
  assert.equal(
    visibleGroupContent('<agent-chat-group-context>\n{"version":1,"members":['),
    "群消息已发送",
  );
});

test("historical group context remains a snapshot and rejects malformed envelopes", () => {
  const c = {
    version: 1,
    group_id: "g",
    title: "Before",
    members: [{ id: "a", name: "Original Agent" }],
    projects: [{ id: "p", title: "Original Project" }],
    recipient: "a",
    active_project: "p",
  };
  const encode = (value: unknown) =>
    "<agent-chat-group-context>\n" +
    JSON.stringify(value) +
    "\n</agent-chat-group-context>\n\nHello";
  const result = decodeGroupMessage(encode(c), "g");
  assert.equal(result.context?.projects[0].title, "Original Project");
  assert.equal(result.text, "Hello");
  assert.equal(decodeGroupMessage(encode(c), "other").context, null);
  assert.equal(
    decodeGroupMessage(encode({ ...c, projects: [null] }), "g").context,
    null,
  );
});
