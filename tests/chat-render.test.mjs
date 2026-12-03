import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
test("user Markdown renders semantic blocks and escapes HTML and executable URLs", async (t) => {
  const dir = path.resolve(".local/render-tests");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `chat-${process.pid}.mjs`);
  t.after(() => rm(file, { force: true }));
  const result = await build({
    stdin: {
      contents:
        "export {MessageText} from './src/live-chat.tsx'; export {ReplyTimeline, ToolActivity, PullRequestCard} from './src/chat-cards.tsx'; export {IssueMarkdown} from './src/issue-markdown.tsx';",
      resolveDir: process.cwd(),
      loader: "tsx",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    packages: "external",
  });
  await writeFile(file, result.outputFiles[0].text);
  const {
    MessageText,
    PullRequestCard,
    ToolActivity,
    ReplyTimeline,
    IssueMarkdown,
  } = await import(pathToFileURL(file).href);
  const imageID = "11111111-2222-4333-8444-555555555555";
  const linkedID = "55555555-4444-4333-8222-111111111111";
  const codeID = "11111111-2222-4333-8444-123456789abc";
  const unboundID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const issue = renderToStaticMarkup(
    createElement(IssueMarkdown, {
      text: [
        `[![图](https://example.invalid/api/attachments/${imageID}/download)](https://images.example.invalid/gallery)`,
        `[打开报告](attachment://${linkedID})`,
        `\`[说明](attachment://${codeID})\``,
        `![无权限示例](attachment://${unboundID})`,
        "[rejected](javascript:alert(1))",
      ].join("\n\n"),
      attachments: [
        {
          id: imageID,
          filename: "图.png",
          contentType: "image/png",
          sizeBytes: 70,
        },
        {
          id: linkedID,
          filename: "guide.md",
          contentType: "text/markdown",
          sizeBytes: 3,
        },
        {
          id: codeID,
          filename: "真实附件.txt",
          contentType: "text/plain",
          sizeBytes: 20,
        },
      ],
      ctx: { workspace: { id: "w" }, notify() {} },
      onOpen() {},
    }),
  );
  assert.match(issue, /class="inline-issue-image"/);
  assert.match(issue, /class="blue-text issue-attachment-link">打开报告/);
  assert.match(issue, /class="file-card".*真实附件.txt/);
  assert.equal((issue.match(/class="file-card"/g) || []).length, 1);
  assert.match(issue, /<span>无权限示例<\/span>/);
  assert.doesNotMatch(
    issue,
    /href="(?:javascript:|attachment:)|src="https:\/\/example.invalid/,
  );
  const html = renderToStaticMarkup(
    createElement(MessageText, {
      text: "### Report\n\n- first\n- second\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n<script>alert(1)</script>\n[x](javascript:alert(1))\n\n```\nSID-5\n```",
      onIssue: () => {},
    }),
  );
  assert(html.includes('role="heading"'));
  assert(html.includes("<ul>"));
  assert(html.includes("<table>"));
  assert(html.includes("&lt;script&gt;"));
  assert(!html.includes("<script>"));
  assert(!html.includes('href="javascript:'));
  assert(html.includes("<code>SID-5</code>"));
  assert(!html.includes("### Report"));
  const formatted = renderToStaticMarkup(
    createElement(MessageText, {
      text: "**加粗** *斜体* ***同时*** **加粗中 *斜体*** `*代码*`",
    }),
  );
  assert(formatted.includes("<strong>加粗</strong>"));
  assert(formatted.includes("<em>斜体</em>"));
  assert(formatted.includes("<strong><em>同时</em></strong>"));
  assert(formatted.includes("<strong>加粗中 <em>斜体</em></strong>"));
  assert(formatted.includes("<code>*代码*</code>"));
  const tools = renderToStaticMarkup(
    createElement(ToolActivity, {
      rows: [1, 2, 3, 4].map((seq) => ({
        task_id: "t",
        seq,
        type: "tool_use",
        tool: "shell",
        input: { cmd: `command-${seq}` },
      })),
      run: {
        status: "completed",
        started_at: "2026-10-19T00:00:00Z",
        completed_at: "2026-10-19T00:00:05Z",
      },
      onOpen: () => {},
    }),
  );
  assert(tools.includes('aria-expanded="false"'));
  const visibleTools = tools.replace(/<[^>]*>/g, "");
  assert(visibleTools.includes("4 步"));
  assert(!tools.includes("command-1"));
  assert(!tools.includes("command-4")); // settled folds are one line until opened
  assert(visibleTools.includes("5秒"));
  assert(tools.includes("— toks/s"));
  assert(tools.includes("lucide-gauge"));
  const speedHtml = renderToStaticMarkup(
    createElement(ToolActivity, {
      rows: [
        { task_id: "t", seq: 1, type: "tool_use", input: { cmd: "test" } },
      ],
      run: { status: "completed" },
      speed: 85,
    }),
  );
  assert(speedHtml.includes("85 toks/s"));

  const activeTools = renderToStaticMarkup(
    createElement(ToolActivity, {
      rows: [1, 2, 3, 4].map((seq) => ({
        task_id: "t",
        seq,
        type: "tool_use",
        tool: "shell",
        input: { cmd: `command-${seq}` },
      })),
      run: { status: "running", started_at: "2026-10-19T00:00:00Z" },
    }),
  );
  assert(!activeTools.includes("command-1"));
  assert(activeTools.includes("command-4"));
  assert(activeTools.includes("运行中"));
  const plain = renderToStaticMarkup(
    createElement(ToolActivity, {
      rows: [{ seq: 1, type: "text", content: "reply" }],
      run: { status: "completed" },
      onOpen: () => {},
    }),
  );
  assert(!plain.includes('class="tool-activity'));
  assert.equal(plain, "");
  const reply = renderToStaticMarkup(
    createElement(ReplyTimeline, {
      rows: [
        {
          seq: 1,
          type: "tool_use",
          tool: "shell",
          input: { cmd: "first-command" },
        },
        { seq: 2, type: "text", content: "first feedback" },
        {
          seq: 3,
          type: "tool_use",
          tool: "shell",
          input: { cmd: "second-command" },
        },
        { seq: 4, type: "text", content: "final feedback" },
      ],
      savedText: "final feedback",
      replying: false,
      renderText: (text) => createElement(MessageText, { text }),
    }),
  );
  assert(!reply.includes("first-command"));
  assert(!reply.includes("second-command"));
  assert.equal((reply.match(/aria-label="工具调用"/g) || []).length, 2);
  assert(reply.indexOf("first feedback") < reply.indexOf("final feedback"));
  assert.equal(reply.split("final feedback").length - 1, 1);
  assert(!reply.includes("查看日志"));
  assert(!reply.includes("执行记录"));
  assert(!reply.includes("task-summary"));
  assert.equal((reply.match(/tool-token-speed/g) || []).length, 1);
  const textOnly = renderToStaticMarkup(
    createElement(ReplyTimeline, {
      rows: [
        { seq: 1, type: "text", content: "Visible " },
        { seq: 2, type: "text", content: "answer." },
        {
          seq: -1,
          type: "generation_metrics",
          input: {
            version: 1,
            step_id: "response:1",
            attempt_id: "1",
            phase: "complete",
            output_tokens: 221,
            decode_ms: 2564,
          },
        },
      ],
      replying: true,
      renderText: (text) => text,
    }),
  );
  assert(textOnly.includes("Visible answer."));
  assert(textOnly.includes("86 toks/s"));
  assert(textOnly.includes("正在回复"));
  assert(!textOnly.includes("思考中"));
  const measured = renderToStaticMarkup(
    createElement(ToolActivity, {
      rows: [
        {
          task_id: "t",
          seq: 1,
          type: "tool_use",
          tool: "shell",
          input: { cmd: "check" },
        },
      ],
      run: { status: "running" },
      speed: 85.3,
    }),
  );
  const visible = measured.replace(/<[^>]*>/g, "");
  assert(visible.includes("85 toks/s"));
  assert(
    !/实时|待用量|阶段均速|均速|估算/.test(visible),
    "speed badge has only its number and unit",
  );
  assert(
    measured.includes("仅在收到真实用量时更新"),
    "the tooltip explains that only real usage updates speed",
  );
  assert(!measured.includes("展示估算"));
  const waiting = renderToStaticMarkup(
    createElement(ReplyTimeline, {
      rows: [
        { seq: 1, type: "tool_use", tool: "shell", task_id: "t" },
        {
          seq: -2,
          type: "generation_metrics",
          task_id: "t",
          input: {
            version: 1,
            step_id: "done",
            attempt_id: "done",
            phase: "complete",
            measurement: "observed",
            output_tokens: 850,
            decode_ms: 10000,
          },
        },
        {
          seq: -1,
          type: "generation_metrics",
          task_id: "t",
          input: {
            version: 1,
            step_id: "next",
            attempt_id: "next",
            phase: "generating",
            measurement: "unavailable",
            output_tokens: null,
            decode_ms: null,
          },
        },
      ],
      replying: true,
      speedActive: true,
      run: { status: "running" },
      renderText: (text) => createElement("p", null, text),
    }),
  );
  assert(
    waiting.includes("85 toks/s"),
    "new pending usage retains the confirmed real speed in the tool card",
  );
  assert(waiting.includes('data-speed-label="阶段均速"'));
  assert(!waiting.includes("— toks/s"));

  const stopped = renderToStaticMarkup(
    createElement(ReplyTimeline, {
      rows: [
        {
          seq: 1,
          type: "tool_use",
          tool: "shell",
          created_at: "2026-10-19T00:00:00Z",
        },
      ],
      savedText: "Stopped.",
      replying: false,
      run: { status: "cancelled" },
      settledAt: "2026-10-19T00:00:04Z",
      renderText: (text) => createElement(MessageText, { text }),
    }),
  );
  assert(stopped.includes("已取消"));
  assert(!stopped.includes("已完成"));
  const pr = {
    id: "p",
    provider: "github",
    repo_owner: "owner",
    repo_name: "repo",
    number: 1,
    title: "Native PR",
    state: "open",
    html_url: "https://github.com/owner/repo/pull/1",
    checks_rollup: "success",
    changed_files: 2,
    additions: 5,
    deletions: 1,
  };
  const unknown = renderToStaticMarkup(createElement(PullRequestCard, { pr }));
  assert(unknown.includes("CI 状态未知"));
  assert(!unknown.includes("CI 通过"));
  assert(unknown.includes("+5"));
  const verified = renderToStaticMarkup(
    createElement(PullRequestCard, { pr: { ...pr, snapshot_available: true } }),
  );
  assert(verified.includes("CI 通过"));
  assert.equal(
    renderToStaticMarkup(
      createElement(PullRequestCard, {
        pr: { ...pr, html_url: "javascript:alert(1)" },
      }),
    ),
    "",
  );
});
