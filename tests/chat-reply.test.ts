import { test } from "node:test";
import assert from "node:assert/strict";
import {
  conversationRows,
  replySegments,
  toolSegmentRun,
  replyIssueReferences,
} from "../src/chat-reply-model.ts";
import type { ChatMessage, TaskLog } from "../src/api.ts";
const log = (
  seq: number,
  type: string,
  content?: string,
  extra = {},
): TaskLog => ({ task_id: "t", seq, type, content, ...extra });
test("group issue results survive saved history and fragmented native replies without exposing tool examples", () => {
  const saved =
    "已创建 **SID-774：检查 10 月 15 日邮箱注册登录及邮件流程代码问题**，并指派给检查 Agent。";
  assert.deepEqual(replyIssueReferences([], saved), ["SID-774"]);
  const rows = [
    log(1, "tool_use", undefined, { input: { cmd: "echo SID-123" } }),
    log(2, "tool_result", undefined, { output: '{"identifier":"SID-123"}' }),
    log(3, "text", "已创建 **SID-"),
    log(4, "text", "774**。"),
    log(5, "tool_use", undefined, { tool: "read" }),
    log(6, "text", "继续处理 SID-774。\n```\nSID-456\n```"),
  ];
  assert.deepEqual(replyIssueReferences(rows, saved), ["SID-774"]);
  assert.deepEqual(
    replyIssueReferences([log(1, "text", "已创建 SID-7")], "", true),
    [],
  );
  assert.deepEqual(
    replyIssueReferences(
      [log(1, "text", "已创建 SID-774，继续处理。")],
      "",
      true,
    ),
    ["SID-774"],
  );
  assert.deepEqual(replyIssueReferences([log(1, "text", "已创建 SID-774")]), [
    "SID-774",
  ]);
  assert.deepEqual(replyIssueReferences([log(1, "error", "SID-500")]), []);
});
test("feedback and tools remain in chronological folds; streamed text fragments concatenate without injected newlines", () => {
  const segments = replySegments(
    [
      log(6, "text", "done"),
      log(1, "text", "Hel"),
      log(2, "text", "lo"),
      log(3, "tool_use", undefined, { tool: "shell" }),
      log(4, "tool_result", undefined, { tool: "shell", output: "ok" }),
      log(5, "text", "intermediate"),
      log(7, "tool_use", undefined, { tool: "read" }),
      log(8, "text", "final"),
    ],
    "final",
  );
  assert.deepEqual(
    segments.map((s) => s.kind),
    ["text", "tools", "text", "tools", "text"],
  );
  assert.equal(segments[0].kind === "text" && segments[0].content, "Hello");
  assert.equal(
    segments[2].kind === "text" && segments[2].content,
    "intermediatedone",
  );
  assert.equal(
    segments.filter((s) => s.kind === "text" && s.content === "final").length,
    1,
  );
});
test("late concurrent tool result updates its original fold rather than creating a fake zero-step call", () => {
  const segments = replySegments([
    log(1, "tool_use", undefined, { call_id: "a", tool: "shell" }),
    log(2, "text", "feedback"),
    log(3, "tool_use", undefined, { call_id: "b", tool: "shell" }),
    log(4, "tool_result", undefined, {
      call_id: "a",
      tool: "shell",
      output: "late",
    }),
    log(5, "tool_result", undefined, {
      call_id: "b",
      tool: "shell",
      output: "new",
    }),
  ]);
  assert.equal(segments.length, 3);
  assert.deepEqual(
    segments.map((s) =>
      s.kind === "tools" ? s.rows.map((l) => l.seq) : s.content,
    ),
    [[1, 4], "feedback", [3, 5]],
  );
});
test("persisted final fills a missing stream suffix and retains earlier feedback without duplicates", () => {
  const logs = [
    log(1, "text", "preface"),
    log(2, "tool_use"),
    log(3, "text", "final par"),
  ];
  const saved = replySegments(logs, "final paragraph");
  assert.deepEqual(
    saved.filter((s) => s.kind === "text").map((s) => s.content),
    ["preface", "final paragraph"],
  );
  assert.deepEqual(
    replySegments(
      [log(1, "text", "first"), log(2, "tool_use"), log(3, "text", "last")],
      "first\n\nlast",
    )
      .filter((s) => s.kind === "text")
      .map((s) => s.content),
    ["first", "last"],
  );
  assert.equal(replySegments([], "ordinary answer")[0].kind, "text");
});
test("reply row and fold identities survive pending-to-persisted handoff and repeated native messages", () => {
  const m = (
    id: string,
    role: "user" | "assistant",
    task = "t",
  ): ChatMessage => ({
    id,
    role,
    task_id: task,
    chat_session_id: "s",
    created_at: "2026-10-19T00:00:00Z",
    content: id,
  });
  const pending: [string, any][] = [
    ["s", { task_id: "t", status: "running", supports_queue: true }],
  ];
  const live = conversationRows([m("u", "user")], pending);
  const complete = conversationRows(
    [m("u", "user"), m("a", "assistant"), m("a2", "assistant")],
    pending,
  );
  assert.equal(live[1].key, complete[1].key);
  assert.equal(complete.length, 2);
  assert.equal(
    complete[1].kind === "assistant" && complete[1].messages.length,
    2,
  );
  const before = replySegments([log(1, "tool_use")]);
  const after = replySegments(
    [log(1, "tool_use"), log(2, "tool_result"), log(3, "text", "answer")],
    "answer",
  );
  assert.equal(before[0].key, after[0].key);
});
test("each tool fold ends at following feedback; only the newest unfinished fold remains running", () => {
  const segments = replySegments([
    log(1, "tool_use", undefined, { created_at: "2026-10-19T00:00:01Z" }),
    log(2, "tool_result", undefined, { created_at: "2026-10-19T00:00:03Z" }),
    log(3, "text", "feedback", { created_at: "2026-10-19T00:00:04Z" }),
    log(4, "tool_use", undefined, { created_at: "2026-10-19T00:00:05Z" }),
  ]);
  assert(segments[0].kind === "tools" && segments[2].kind === "tools");
  const first = toolSegmentRun(segments[0], segments[1], true, {
    status: "running",
  });
  const last = toolSegmentRun(segments[2], undefined, true, {
    status: "running",
  });
  assert.equal(first.status, "completed");
  assert.equal(first.completed_at, "2026-10-19T00:00:04Z");
  assert.equal(last.status, "running");
  assert.equal(last.completed_at, undefined);
});

test("native adjacent feedback and final answer coalesce without echoing the persisted suffix", () => {
  const segments = replySegments(
    [
      log(1, "text", "阶段一"),
      log(2, "tool_use"),
      log(3, "text", "阶段二"),
      log(4, "text", "阶段三：完成"),
    ],
    "阶段三：完成",
  );
  assert.deepEqual(
    segments.filter((s) => s.kind === "text").map((s) => s.content),
    ["阶段一", "阶段二\n\n阶段三：完成"],
  );
});

test("cancelled native replies keep the last tool fold cancelled even when a saved stop notice follows", () => {
  const segments = replySegments(
    [log(1, "tool_use", undefined, { created_at: "2026-10-19T00:00:00Z" })],
    "Stopped.",
  );
  assert(segments[0].kind === "tools");
  assert.equal(
    toolSegmentRun(
      segments[0],
      segments[1],
      false,
      { status: "cancelled" },
      "2026-10-19T00:00:04Z",
      true,
    ).status,
    "cancelled",
  );
});
test("a reconnect fills a partial final suffix after coalesced intermediate feedback", () => {
  const segments = replySegments(
    [log(1, "text", "earlier feedback\n\nfinal par")],
    "final paragraph",
  );
  assert.deepEqual(
    segments.filter((s) => s.kind === "text").map((s) => s.content),
    ["earlier feedback\n\nfinal paragraph"],
  );
});

test("group reply cards retain additional batches across streamed and saved results while ignoring tool examples", () => {
  const rows = [
    log(1, "tool_result", undefined, { output: "SID-999" }),
    log(2, "text", "SID-1 SID-2 SID-3 SID-4 SID-5 SID-6 SID-7。"),
  ];
  assert.deepEqual(
    replyIssueReferences(rows, "", false, 100),
    Array.from({ length: 7 }, (_, i) => `SID-${i + 1}`),
  );
  assert.equal(replyIssueReferences(rows).length, 3);
});
