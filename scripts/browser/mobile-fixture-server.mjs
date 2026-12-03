// Isolated browser contract fixtures. Never contacts Multica or executes Agents.
// node scripts/browser/mobile-fixture-server.mjs --image /path/to/a-real.png
import { createServer } from "node:http";
import { readFile, mkdtemp, rm, mkdir } from "node:fs/promises";
import { createAutopilotAccountFixture } from "./autopilot-account-fixture.mjs";
import { GroupStore } from "../../server/groups.mjs";
import { quotaFixture } from "./quota-fixtures.mjs";
import path from "node:path";
const root = process.cwd();
const hourlyMode = process.argv.includes("--usage-hourly");
const hourlyGatewayMode = process.argv.includes("--hourly-gateway");
let hourlyStatus = 404;
let distributionStatus = 200;
const i18nMode = process.argv.includes("--i18n");
let i18nAuthenticated = true;
const performanceMode = process.argv.includes("--chat-performance");
const performanceReads = [];
let performanceLogDelay = 2500,
  performanceHistoryStatus = 200;
const navigationMode =
  performanceMode || process.argv.includes("--history-navigation");
let navigationCount = performanceMode ? 480 : 80;
const navigationRows = () =>
  Array.from({ length: navigationCount }, (_, i) => ({
    id: `99000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    seq: i + 1,
    chat_session_id: "33333333-3333-4333-8333-333333333333",
    role: i % 2 ? "assistant" : "user",
    speaker: i % 2 ? "Mika" : "我",
    ...(performanceMode && i % 2
      ? {
          task_id:
            i === navigationCount - 1
              ? T
              : `98000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
          agent_id: B,
        }
      : {}),
    ...(performanceMode && i % 40 === 1 ? { attachments: [files[0]] } : {}),
    content: performanceMode
      ? `第 ${i + 1} 条${i % 2 ? "已完成回复" : "提问"}：历史正文应该优先显示。`
      : i % 2
        ? `第 ${i + 1} 条回复。` +
          "这段较长的回复用于验证阅读旧消息时保持位置，以及右侧提问导航的滚动定位。".repeat(
            14,
          )
        : `第 ${i + 1} 条测试提问：请核对长对话导航和最新消息定位。`,
    created_at: new Date(1792641600000 + i * 1000).toISOString(),
  }));
const contextUsageMode = process.argv.includes("--context-usage");
let contextStatus = 200,
  contextUsed = 123800,
  usageMultiplier = 1;
const syncMedia = process.argv.includes("--sync-media");
let attachmentStatus = 200;
const historySpeed = process.argv.includes("--history-speed");
let historyListDelay = 2500,
  directHistoryDelay = 0,
  groupHistoryDelay = 0,
  directHistoryStatus = 200,
  groupHistoryStatus = 200,
  directHistoryCount = 100;
const historySpeedReads = [];
const liveFeedback = process.argv.includes("--live-feedback");
let feedbackRows = [],
  feedbackDelay = 0,
  feedbackStatus = 200;
const feedbackReads = [];
const inlineComposer =
  performanceMode || process.argv.includes("--inline-composer");
const richComposer = inlineComposer || process.argv.includes("--rich-composer");
const uploadedFiles = [];
let uploadDelay = 0,
  uploadStatus = 200;
const richSource = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
let quotaMode = "ready",
  quotaRefreshes = 0;
const distArg = process.argv.indexOf("--dist");
const qaDist = distArg >= 0 ? process.argv[distArg + 1] : "dist";
const AP1 = "77777777-7777-4777-8777-777777777771",
  AP2 = "77777777-7777-4777-8777-777777777772",
  QT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  QM = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  GT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
let automationEnabled = false,
  automationDenied = false,
  queueScope = "",
  queueConflict = false,
  nativeQueued = true,
  groupQueued = true,
  groupDraftConsumed = false;
const nativeRestores = [],
  fixtureDeliveries = new Map(),
  operations = {
    nativeEdits: [],
    nativePosts: [],
    groupEdits: [],
    groupPosts: [],
    syncs: 0,
  };
const automationList = () =>
  [AP1, AP2].map((id, i) => ({
    id,
    title: i ? "每周项目总结" : "每日新闻摘要",
    description: "隔离自动化，不执行真实任务",
    status: "active",
    execution_mode: i ? "run_only" : "create_issue",
    assignee_id: "ee8f7474-7406-4178-b8bc-5085f62f9ec2",
    assignee_type: "agent",
    workspace_id: "11111111-1111-4111-8111-111111111111",
    next_run_at: "2026-10-21T01:00:00Z",
  }));
await mkdir(path.join(root, ".local"), { recursive: true });
const fixtureDir = await mkdtemp(path.join(root, ".local/desktop-ui-fixture-"));
const groupStore = new GroupStore(path.join(fixtureDir, "groups.json"));
let detailsDelay = 0,
  detailsStatus = 200,
  squadStatus = 200,
  fixtureView = "after";
const nativeResources = [];
const fixtureIssue = "99999999-9999-4999-8999-999999999999";
const fixtureSquad = "88888888-8888-4888-8888-888888888888";
const imageArg = process.argv.indexOf("--image");
const image =
  imageArg >= 0
    ? await readFile(process.argv[imageArg + 1])
    : Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=",
        "base64",
      );
export const W = "11111111-1111-4111-8111-111111111111",
  S = "33333333-3333-4333-8333-333333333333",
  G = "44444444-4444-4444-8444-444444444444",
  T = "55555555-5555-4555-8555-555555555555";
const autopilotAccountFixture = process.argv.includes("--autopilot-account")
  ? createAutopilotAccountFixture(W)
  : null;
const A = "ee8f7474-7406-4178-b8bc-5085f62f9ec2",
  B = "548b9217-6c79-475b-a344-c066dd153f57";
const stamp = "2026-10-19T08:00:00Z";
// Identity fields read with multica agent list on 2026-10-19. Other data is
// deliberately synthetic. This is UI verification, not business acceptance.
const agents = [
  { id: A, name: "Mika", avatar_url: "emoji:🦄" },
  { id: B, name: "hermes-researcher", avatar_url: "emoji:🐯" },
  ...(process.argv.includes("--group-settings")
    ? Array.from({ length: 33 }, (_, i) => ({
        id: `99999999-2222-4222-8222-${String(i + 1).padStart(12, "0")}`,
        name:
          i === 0
            ? "内容策划与资料研究智能体（长名称验证）"
            : `测试成员 ${i + 1}`,
      }))
    : []),
].map((a) => ({
  ...a,
  description: "隔离界面验证；不会执行真实 Agent",
  status: "idle",
  runtime_id: "runtime-fixture",
  model: "fixture",
}));
let groupSaveStatus = 200;
const groupSettingsWrites = [];
let issueCards = process.argv.includes("--compact-issues")
  ? "compact"
  : process.argv.includes("--issue-cards")
    ? "saved"
    : "";
let compactRunning = true,
  compactTaskStatus = 200,
  compactFirstState = "blocked";
const compactRows = () =>
  Array.from({ length: 7 }, (_, i) => ({
    id: i
      ? `99999999-9999-4999-8999-${String(i + 42).padStart(12, "0")}`
      : fixtureIssue,
    identifier: `FIXTURE-${i + 42}`,
    title: i
      ? `检查第 ${i + 1} 项群聊事项及很长的移动端截断标题`
      : "修复阻塞的登录问题",
    description: "隔离 Issue 卡片验证，不创建真实任务。",
    workspace_id: W,
    status: i
      ? [
          "",
          "in_progress",
          "todo",
          "in_review",
          "done",
          "cancelled",
          "backlog",
        ][i]
      : compactFirstState,
    priority: "none",
    assignee_type: i === 6 ? "member" : "agent",
    assignee_id: i === 6 ? "member-fixture" : A,
    created_at: stamp,
    updated_at: stamp,
  }));
const compactResultText =
  "请处理：" +
  Array.from({ length: 7 }, (_, i) => `FIXTURE-${i + 42}`).join("、") +
  "。" +
  (process.argv.includes("--issue-aliases")
    ? ` 同一任务：[检查任务](mention://issue/${fixtureIssue})。`
    : "");
let issueCardStatus = 200;
const issueCardReads = [];
const issueResultText =
  "已创建 **FIXTURE-42：检查邮箱注册登录流程**，并指派给 **Mika**。" +
  (process.argv.includes("--issue-aliases")
    ? ` [查看任务详情](mention://issue/${fixtureIssue})。`
    : "");
const video = await readFile(
  path.join(root, "scripts/browser/media/preview.webm"),
);
const audio = await readFile(
  path.join(root, "scripts/browser/media/preview.wav"),
);
const files = [
  {
    id: "66666666-6666-4666-8666-666666666661",
    filename: "preview.png",
    content_type: "image/png",
    size_bytes: image.length,
  },
  {
    id: "66666666-6666-4666-8666-666666666662",
    filename: "report.md",
    content_type: "text/markdown",
    size_bytes: 180,
  },
  {
    id: "66666666-6666-4666-8666-666666666663",
    filename: "sandbox.html",
    content_type: "text/html",
    size_bytes: 500,
  },
  {
    id: "66666666-6666-4666-8666-666666666664",
    filename: "denied.md",
    content_type: "text/markdown",
    size_bytes: 20,
  },
  {
    id: "66666666-6666-4666-8666-666666666665",
    filename: "large.md",
    content_type: "text/markdown",
    size_bytes: 2097153,
  },
  {
    id: "66666666-6666-4666-8666-666666666666",
    filename: "archive.zip",
    content_type: "application/zip",
    size_bytes: 20,
  },
  {
    id: "66666666-6666-4666-8666-666666666667",
    filename: "preview.webm",
    content_type: "video/webm",
    size_bytes: video.length,
  },
  {
    id: "66666666-6666-4666-8666-666666666668",
    filename: "preview.wav",
    content_type: "audio/wav",
    size_bytes: audio.length,
  },
  {
    id: "66666666-6666-4666-8666-666666666669",
    filename: "broken.webm",
    content_type: "video/webm",
    size_bytes: 12,
  },
];
const group = {
  id: G,
  record_backend: "issue",
  title: "隔离验证协作群",
  captain_id: A,
  agent_ids: [A, B],
  project_ids: [],
  squad_ids: [fixtureSquad],
  lanes: {},
  revision: 1,
  status: "active",
  created_at: stamp,
  updated_at: stamp,
};
await groupStore.transaction((db) => {
  db.scopes[groupStore.scopeKey("qa-user", W)] = [group];
});
let phase =
  historySpeed || syncMedia || contextUsageMode || navigationMode ? 3 : 0;
let historyCount = historySpeed ? 100 : 0,
  historyFailure = false;
let speedFixture = false;
let metricsPush = false,
  metricsOffline = false,
  metricsOutput = null;
let longMessages = false;
const longReply = () =>
  Array.from(
    { length: 24 },
    (_, i) =>
      `第${i + 1}段：${"这是用于检查聊天气泡自然展开的长篇回复，正文应完整显示，工具卡片调整不应改变正文的宽度。".repeat(3)}`,
  ).join("\n\n") + "\n\n长篇回复结束标记";
let handoffMode = "none";
const handoffCalls = [];
const handoffs = () =>
  handoffMode === "none"
    ? undefined
    : {
        can_resume: ["resumable", "denied", "captain-resumable"].includes(
          handoffMode,
        ),
        deliveries: ["resumable", "denied", "captain-resumable"].includes(
          handoffMode,
        )
          ? []
          : [
              {
                id: "handoff-fixture",
                agent_id: handoffMode.startsWith("captain-") ? A : B,
                name: handoffMode.startsWith("captain-")
                  ? "Mika"
                  : "hermes-researcher",
                state:
                  handoffMode === "stopped"
                    ? "cancelled"
                    : handoffMode.replace(/^captain-/, ""),
                error:
                  handoffMode === "failed" ? "隔离验证：成员调用权限不足" : "",
              },
            ],
        blocked:
          handoffMode === "captain-resumable"
            ? [
                {
                  agent_id: A,
                  name: "Mika",
                  reason: "已参与此转交链，未重复唤醒",
                },
              ]
            : handoffMode.startsWith("captain-")
              ? []
              : [
                  {
                    agent_id: "outside-fixture",
                    name: "群外成员",
                    reason: "不是本群成员",
                  },
                ],
      };
const clients = new Set();
const metricClients = new Set();
let metricsPhase = "complete",
  metricsPrevious = null;
const currentMetricRows = () =>
  metricsOutput === null && metricsPhase !== "generating"
    ? []
    : [
        {
          task_id: T,
          seq: -7,
          type: "generation_metrics",
          input: {
            version: 1,
            step_id: "push-fixture",
            attempt_id: "push-fixture",
            output_tokens: metricsOutput,
            decode_ms: metricsOutput === null ? null : 10000,
            phase: metricsPhase,
            measurement: metricsOutput === null ? "unavailable" : "observed",
          },
        },
      ];
const metricRows = () => [
  ...(metricsPrevious === null
    ? []
    : [
        {
          task_id: T,
          seq: -8,
          type: "generation_metrics",
          input: {
            version: 1,
            step_id: "prior-step",
            attempt_id: "prior-step",
            output_tokens: metricsPrevious,
            decode_ms: 10000,
            phase: "complete",
            measurement: "observed",
          },
        },
      ]),
  ...currentMetricRows(),
];
const pushMetrics = (res) =>
  res.write(
    `data: ${JSON.stringify({ type: "metrics:snapshot", task_id: T, rows: metricRows() })}\n\n`,
  );
const event = (data) => {
  for (const client of clients)
    client.write(`data: ${JSON.stringify(data)}\n\n`);
};
const logsForPhase = () =>
  issueCards === "stream"
    ? [
        {
          seq: 1,
          type: "tool_use",
          tool: "shell",
          input: { cmd: "multica issue create" },
        },
        {
          seq: 2,
          type: "tool_result",
          tool: "shell",
          output: "FIXTURE-99 是工具输出示例，不应成为卡片",
        },
        ...(phase >= 2
          ? [
              { seq: 3, type: "text", content: "已创建 **FIXTURE-" },
              { seq: 4, type: "text", content: "42**，请查看进度。" },
            ]
          : []),
      ]
    : [
        {
          seq: 1,
          type: "tool_use",
          call_id: "call-1",
          tool: "shell",
          input: { cmd: "node --test" },
          created_at: stamp,
        },
        {
          seq: 2,
          type: "tool_result",
          call_id: "call-1",
          tool: "shell",
          output: "Checks complete",
          created_at: "2026-10-19T08:00:02Z",
        },
        ...(phase >= 2
          ? [
              {
                seq: 3,
                type: "text",
                content: longMessages
                  ? longReply()
                  : "第一段检查完成，继续核对文件。",
                created_at: "2026-10-19T08:00:03Z",
              },
              {
                seq: 4,
                type: "tool_use",
                call_id: "call-2",
                tool: "read",
                input: { path: "report.md" },
                created_at: "2026-10-19T08:00:04Z",
              },
            ]
          : []),
        ...(phase >= 3
          ? [
              {
                seq: 5,
                type: "tool_result",
                call_id: "call-2",
                tool: "read",
                output: "Report reviewed",
                created_at: "2026-10-19T08:00:08Z",
              },
              {
                seq: 6,
                type: "text",
                content: "两段检查已完成。完整反馈保留在左侧。",
                created_at: "2026-10-19T08:00:09Z",
              },
            ]
          : []),
        ...(speedFixture
          ? [
              {
                seq: phase >= 3 ? 8 : 7,
                type: "generation_metrics",
                input: {
                  version: 1,
                  step_id: "fixture-step",
                  attempt_id: "fixture-attempt",
                  output_tokens: phase >= 3 ? 1700 : 850,
                  decode_ms: phase >= 3 ? 20000 : 10000,
                },
              },
            ]
          : []),
        ...metricRows(),
      ].map((l) => ({ ...l, task_id: T }));
const logs = () => (phase === -1 ? [] : logsForPhase());
const messages = () => [
  ...(inlineComposer
    ? operations.nativePosts.map((m, i) => ({
        id: `dddddddd-dddd-4ddd-8ddd-${String(i + 1).padStart(12, "0")}`,
        chat_session_id: S,
        role: "user",
        content: m.content,
        task_id: T,
        created_at: new Date(1792641600000 + i).toISOString(),
        attachments: uploadedFiles.filter((f) =>
          m.attachment_ids?.includes(f.id),
        ),
      }))
    : []),
  ...(queueScope === "direct" && nativeQueued
    ? [
        {
          id: QM,
          chat_session_id: S,
          role: "user",
          content: "待编辑的私聊消息",
          task_id: QT,
          attachments: [files[1]],
          created_at: stamp,
        },
      ]
    : []),
  {
    id: "user-1",
    chat_session_id: S,
    role: "user",
    content: longMessages
      ? "用户长消息：" + "聊天气泡应按正文展开并允许较长的文本行。".repeat(60)
      : "请检查附件并展示工具活动。",
    created_at: stamp,
  },
  ...(phase >= 3
    ? [
        {
          id: "assistant-1",
          chat_session_id: S,
          role: "assistant",
          content: issueCards
            ? issueResultText
            : "两段检查已完成。完整反馈保留在左侧。",
          task_id: T,
          elapsed_ms: 9000,
          created_at: "2026-10-19T08:00:09Z",
        },
      ]
    : []),
  {
    id: "user-files",
    chat_session_id: S,
    role: "user",
    content: "隔离验证附件：图片 / Markdown / HTML / 权限 / 大小 / 不支持类型",
    attachments: files,
    created_at: "2026-10-19T08:00:10Z",
  },
];
const json = (res, data, status = 200) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
};
const session = {
  id: S,
  workspace_id: W,
  agent_id: A,
  creator_id: "qa-user",
  title: performanceMode
    ? "car customer · 隔离性能验证"
    : "隔离验证 · 附件与工具",
  status: "active",
  created_at: stamp,
  updated_at: stamp,
  last_message: { content: "隔离界面验证", created_at: stamp },
  unread_count: 0,
};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1:4484"),
    p = url.pathname;
  if (performanceMode && p === "/__qa/performance") {
    if (url.searchParams.has("logDelay"))
      performanceLogDelay = Number(url.searchParams.get("logDelay"));
    if (url.searchParams.has("historyStatus"))
      performanceHistoryStatus = Number(url.searchParams.get("historyStatus"));
    return json(res, {
      reads: performanceReads,
      uploaded: uploadedFiles.map((f) => f.filename),
    });
  }
  if (
    performanceMode &&
    (p.startsWith("/api/") || p.startsWith("/app/attachments/"))
  ) {
    const row = { path: req.url, at: Date.now() };
    performanceReads.push(row);
    res.on("close", () => {
      row.end = Date.now();
      row.finished = res.writableFinished;
    });
  }
  if (performanceMode && p.startsWith("/api/tasks/")) {
    if (performanceLogDelay)
      await new Promise((r) => setTimeout(r, performanceLogDelay));
    return json(
      res,
      logs().map((row) => ({ ...row, task_id: p.split("/")[3] })),
    );
  }
  const thumbnail = p.match(/^\/app\/attachments\/([a-f0-9-]+)\/thumbnail$/);
  if (thumbnail) {
    const file = [...files, ...uploadedFiles].find(
      (f) => f.id === thumbnail[1],
    );
    if (!file) return json(res, { error: "forbidden" }, 403);
    res.writeHead(200, { "Content-Type": "image/png" });
    return res.end(image);
  }
  if (hourlyMode && p === "/__qa/hourly") {
    hourlyStatus = Number(url.searchParams.get("status") || 404);
    distributionStatus = Number(
      url.searchParams.get("distributionStatus") || 200,
    );
    return json(res, { hourlyStatus, distributionStatus });
  }
  if (hourlyMode && p === "/api/dashboard/usage/hourly") {
    const end = url.searchParams.get("end");
    const status = end ? distributionStatus : hourlyStatus;
    if (hourlyGatewayMode && status === 404) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("404 page not found\n");
    }
    if (![200, 298, 299].includes(status))
      return json(res, { error: "Hourly fixture error " + status }, status);
    return json(
      res,
      status === 299
        ? { invalid: true }
        : {
            date: url.searchParams.get("date"),
            ...(end && status !== 298 ? { end } : {}),
            timezone: url.searchParams.get("tz"),
            hours: [
              {
                hour: 14,
                input_tokens: end && status === 200 ? 1000100 : 1000000,
                output_tokens: 200000,
                cache_read_tokens: 3000000,
                cache_write_tokens: 50000,
              },
            ],
          },
    );
  }
  if (
    hourlyMode &&
    (p.startsWith("/api/dashboard/usage/") ||
      /^\/api\/runtimes\/[^/]+\/usage/.test(p))
  ) {
    const date = new Intl.DateTimeFormat("en-CA", {
      timeZone: url.searchParams.get("tz") || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    return json(res, [
      {
        date,
        agent_id: A,
        input_tokens: 1000000,
        output_tokens: 200000,
        cache_read_tokens: 3000000,
        cache_write_tokens: 50000,
        task_count: 1,
      },
    ]);
  }
  if (autopilotAccountFixture) {
    const handled = await autopilotAccountFixture.handle(req, url);
    if (handled) return json(res, handled.data, handled.status || 200);
  }
  if (i18nMode && p === "/__qa/i18n-auth") {
    i18nAuthenticated = url.searchParams.get("authenticated") !== "0";
    return json(res, { authenticated: i18nAuthenticated });
  }
  if (i18nMode && p === "/app/session" && !i18nAuthenticated)
    return json(res, { error: "unauthorized" }, 401);
  if (navigationMode && p === "/__qa/navigation") {
    if (url.searchParams.has("count"))
      navigationCount = Number(url.searchParams.get("count"));
    return json(res, { count: navigationCount });
  }
  if (inlineComposer && p === "/__qa/inline-composer") {
    uploadDelay = Number(url.searchParams.get("delay") || 0);
    uploadStatus = Number(url.searchParams.get("status") || 200);
    return json(res, { uploadDelay, uploadStatus });
  }
  if (contextUsageMode && p === "/__qa/context-usage") {
    if (url.searchParams.has("status"))
      contextStatus = Number(url.searchParams.get("status"));
    if (url.searchParams.has("used"))
      contextUsed = Number(url.searchParams.get("used"));
    if (url.searchParams.has("multiplier"))
      usageMultiplier = Number(url.searchParams.get("multiplier"));
    return json(res, { contextStatus, contextUsed, usageMultiplier });
  }
  if (contextUsageMode && /^\/app\/tasks\/[^/]+\/context$/.test(p))
    return json(
      res,
      contextStatus === 200
        ? {
            task_id: T,
            context: {
              used_tokens: contextUsed,
              window_tokens: 300000,
              input_tokens: contextUsed - 1000,
              cache_read_tokens: 30000,
              output_tokens: 1000,
              observed_at: Date.now(),
            },
          }
        : { error: "用量无权访问" },
      contextStatus,
    );
  if (contextUsageMode && p.startsWith("/api/dashboard/usage/")) {
    const days = Number(url.searchParams.get("days") || 30) * usageMultiplier;
    const values = (n) => ({
      input_tokens: n * 100,
      output_tokens: n * 10,
      cache_read_tokens: n * 4,
      cache_write_tokens: n,
      task_count: n,
    });
    return json(
      res,
      p.endsWith("by-agent")
        ? [
            { agent_id: A, ...values(days) },
            { agent_id: B, ...values(days * 2) },
          ]
        : [{ date: "2026-10-22", ...values(days * 3) }],
    );
  }
  if ((historySpeed || syncMedia) && p === "/__qa/history-speed") {
    const params = url.searchParams;
    if (params.has("attachmentStatus"))
      attachmentStatus = Number(params.get("attachmentStatus"));
    if (params.has("listDelay"))
      historyListDelay = Number(params.get("listDelay"));
    if (params.has("directDelay"))
      directHistoryDelay = Number(params.get("directDelay"));
    if (params.has("groupDelay"))
      groupHistoryDelay = Number(params.get("groupDelay"));
    if (params.has("directStatus"))
      directHistoryStatus = Number(params.get("directStatus"));
    if (params.has("groupStatus"))
      groupHistoryStatus = Number(params.get("groupStatus"));
    if (params.has("directCount"))
      directHistoryCount = Number(params.get("directCount"));
    if (params.has("groupCount"))
      historyCount = Number(params.get("groupCount"));
    return json(res, { reads: historySpeedReads });
  }
  if (liveFeedback && p === "/__qa/feedback") {
    if (url.searchParams.has("reset")) {
      feedbackRows = [];
      feedbackReads.length = 0;
      phase = 0;
    }
    if (url.searchParams.has("delay"))
      feedbackDelay = Math.min(5000, Number(url.searchParams.get("delay")));
    if (url.searchParams.has("status"))
      feedbackStatus = Number(url.searchParams.get("status"));
    if (req.method === "POST") {
      let raw = "";
      for await (const c of req) raw += c;
      const { persist = false, emit = true, ...data } = JSON.parse(raw);
      const row = { task_id: T, created_at: new Date().toISOString(), ...data };
      if (persist)
        feedbackRows = [...feedbackRows.filter((r) => r.seq !== row.seq), row];
      if (emit) event({ type: "task:message", payload: row });
    }
    return json(res, { reads: feedbackReads, rows: feedbackRows, phase });
  }
  if (p === "/__qa/operations") return json(res, operations);
  if (p === "/__qa/issue-cards") {
    if (url.searchParams.has("mode")) issueCards = url.searchParams.get("mode");
    if (url.searchParams.has("status"))
      issueCardStatus = Number(url.searchParams.get("status"));
    if (url.searchParams.has("running"))
      compactRunning = url.searchParams.get("running") === "1";
    if (url.searchParams.has("taskStatus"))
      compactTaskStatus = Number(url.searchParams.get("taskStatus"));
    if (url.searchParams.has("state"))
      compactFirstState = url.searchParams.get("state");
    return json(res, {
      mode: issueCards,
      status: issueCardStatus,
      reads: issueCardReads,
    });
  }
  if (p === "/__qa/group-settings") {
    if (url.searchParams.has("saveStatus"))
      groupSaveStatus = Number(url.searchParams.get("saveStatus"));
    return json(res, {
      saveStatus: groupSaveStatus,
      writes: groupSettingsWrites,
    });
  }
  if (p === "/__qa/quota") {
    if (url.searchParams.has("mode")) quotaMode = url.searchParams.get("mode");
    return json(res, { mode: quotaMode, refreshes: quotaRefreshes });
  }
  if (p === "/app/quota" || p === "/app/quota/refresh") {
    if (req.headers["x-workspace-id"] !== W)
      return json(res, { error: "请选择工作区" }, 400);
    if (p.endsWith("/refresh")) {
      quotaRefreshes++;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return quotaMode === "error"
      ? json(res, { error: "隔离验证：服务商暂时不可用" }, 503)
      : json(res, quotaFixture(quotaMode));
  }
  if (p === "/__qa/automation") {
    if (url.searchParams.has("enabled"))
      automationEnabled = url.searchParams.get("enabled") === "1";
    if (url.searchParams.has("denied"))
      automationDenied = url.searchParams.get("denied") === "1";
    return json(res, { automationEnabled, automationDenied });
  }
  if (p === "/__qa/queue") {
    queueScope = url.searchParams.get("scope") || "";
    queueConflict = url.searchParams.get("conflict") === "1";
    nativeQueued = true;
    groupQueued = true;
    groupDraftConsumed = false;
    nativeRestores.length = 0;
    phase = 0;
    return json(res, { queueScope, queueConflict });
  }
  if (p === `/api/tasks/${QT}/cancel` && req.method === "POST") {
    operations.nativeEdits.push(Object.fromEntries(url.searchParams));
    if (queueConflict)
      return json(res, { error: "task is no longer queued" }, 409);
    if (
      url.searchParams.get("expected_status") !== "queued" ||
      url.searchParams.get("chat_session_id") !== S ||
      url.searchParams.get("queue_action") !== "edit"
    )
      return json(res, { error: "invalid queue edit" }, 400);
    nativeQueued = false;
    const restored = {
      id: QM,
      task_id: QT,
      chat_session_id: S,
      content: "待编辑的私聊消息",
      attachments: [files[1]],
    };
    nativeRestores.push(restored);
    return json(res, {
      cancelled_chat_message: {
        ...restored,
        message_id: QM,
        restore_to_input: true,
      },
    });
  }
  if (
    p === `/api/chat/sessions/${S}/draft-restores/${QM}` &&
    req.method === "DELETE"
  ) {
    nativeRestores.length = 0;
    return json(res, { consumed: true });
  }
  if (p === `/api/chat/sessions/${S}/messages` && req.method === "POST") {
    let raw = "";
    for await (const c of req) raw += c;
    operations.nativePosts.push(JSON.parse(raw));
    return json(
      res,
      {
        task_id: T,
        message_id: inlineComposer
          ? `dddddddd-dddd-4ddd-8ddd-${String(operations.nativePosts.length).padStart(12, "0")}`
          : "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        created_at: new Date().toISOString(),
        queued: true,
        attachment_ids: JSON.parse(raw).attachment_ids || [],
      },
      202,
    );
  }
  if (p === `/app/groups/${G}/turns/${GT}/edit` && req.method === "POST") {
    operations.groupEdits.push({ method: req.method });
    if (queueConflict)
      return json(
        res,
        { error: "这条消息已开始执行，无法移回输入框，请刷新队列。" },
        409,
      );
    groupQueued = false;
    return json(res, {
      id: GT,
      content: "待编辑的群聊消息",
      attachments: [files[1]],
      agent_id: B,
      project_id: null,
      preparation_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    });
  }
  if (
    p === `/app/groups/${G}/turns/${GT}/edit-draft` &&
    req.method === "DELETE"
  ) {
    groupDraftConsumed = true;
    return json(res, { consumed: true });
  }
  if (richComposer && p === `/app/groups/${G}/prepare`) {
    for await (const c of req) {
    } // Consume multipart preparation input in this isolated fixture.
    return json(res, {
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      session_id: S,
    });
  }
  if (richComposer && p === "/api/upload-file") {
    let raw = "";
    for await (const c of req) raw += c;
    if (!inlineComposer) return json(res, files[0]);
    if (uploadDelay) await new Promise((r) => setTimeout(r, uploadDelay));
    if (uploadStatus !== 200)
      return json(res, { error: "隔离上传失败" }, uploadStatus);
    const file = {
      ...files[0],
      id: `77777777-7777-4777-8777-${String(uploadedFiles.length + 1).padStart(12, "0")}`,
      filename: raw.match(/filename="([^"]+)"/)?.[1] || "pasted.png",
    };
    uploadedFiles.push(file);
    return json(res, file);
  }
  if (p === `/app/groups/${G}/messages` && req.method === "POST") {
    let raw = "";
    for await (const c of req) raw += c;
    const message = JSON.parse(raw);
    operations.groupPosts.push(message);
    return json(
      res,
      {
        turn_id: "new-turn",
        message: {
          id: "new-message",
          reply_to: message.reply_to,
          quoted_message: message.reply_to
            ? {
                id: message.reply_to,
                speaker: "Mika",
                content: "我已核对布局。",
              }
            : null,
          seq: 200,
          role: "user",
          speaker: "我",
          content: message.content,
          created_at: new Date().toISOString(),
          attachments: [files[1]],
        },
      },
      202,
    );
  }
  if (p === `/app/groups/${G}/automations`) {
    const current = (
      await groupStore.handle({
        endpoint: `/app/groups/${G}`,
        method: "GET",
        data: {},
        user: "qa-user",
        workspace: W,
      })
    ).data;
    return json(res, {
      bindings: (current.automations || []).map((b) => ({
        ...b,
        checked_at: new Date().toISOString(),
        error: automationDenied ? "自动化或报告已不可访问，请核对权限。" : "",
      })),
    });
  }
  if (p === `/app/groups/${G}/automations/sync`) {
    operations.syncs++;
    return json(res, { syncing: true }, 202);
  }
  if (p === "/__qa/layout") {
    longMessages = url.searchParams.get("long") === "1";
    return json(res, { longMessages });
  }
  if (p === "/__qa/details") {
    if (url.searchParams.has("delay"))
      detailsDelay = Math.max(
        0,
        Math.min(5000, Number(url.searchParams.get("delay")) || 0),
      );
    if (url.searchParams.has("status"))
      detailsStatus = Number(url.searchParams.get("status")) || 200;
    if (url.searchParams.has("squadStatus"))
      squadStatus = Number(url.searchParams.get("squadStatus")) || 200;
    if (["before", "after"].includes(url.searchParams.get("view")))
      fixtureView = url.searchParams.get("view");
    return json(res, {
      delay: detailsDelay,
      status: detailsStatus,
      squadStatus,
      view: fixtureView,
    });
  }
  if (
    req.method === "GET" &&
    p.startsWith(`/api/squads/${fixtureSquad}`) &&
    squadStatus !== 200
  )
    return json(res, { error: "隔离小队读取故障" }, squadStatus);
  const detailRead =
    req.method === "GET" &&
    (/^\/api\/agents\/[^/]+(?:\/(?:skills|mcp-servers))?$/.test(p) ||
      p === "/api/projects/project-fixture/resources" ||
      p === `/app/groups/${G}/squads`);
  if (detailRead) {
    if (detailsDelay)
      await new Promise((resolve) => setTimeout(resolve, detailsDelay));
    if (detailsStatus !== 200)
      return json(res, { error: "隔离读取故障" }, detailsStatus);
  }
  if (p === "/__qa/handoff") {
    if (url.searchParams.has("mode")) {
      handoffMode = url.searchParams.get("mode");
      handoffCalls.length = 0;
    }
    return json(res, { mode: handoffMode, calls: handoffCalls });
  }
  if (
    req.method === "POST" &&
    [
      `/app/groups/${G}/messages/g1/handoffs`,
      `/app/groups/${G}/turns/handoff-fixture/cancel`,
      `/app/groups/${G}/turns/handoff-fixture/retry`,
    ].includes(p)
  ) {
    handoffCalls.push({ path: p, workspace: req.headers["x-workspace-id"] });
    if (handoffMode === "denied")
      return json(res, { error: "隔离验证：无权恢复转交" }, 403);
    handoffMode =
      (handoffMode.startsWith("captain-") ? "captain-" : "") +
      (p.endsWith("/cancel") ? "stopped" : "running");
    return json(res, handoffs(), 202);
  }
  if (p === "/__qa/metrics") {
    if (url.searchParams.has("enabled"))
      metricsPush = url.searchParams.get("enabled") === "1";
    if (url.searchParams.has("offline"))
      metricsOffline = url.searchParams.get("offline") === "1";
    if (url.searchParams.has("previous"))
      metricsPrevious =
        url.searchParams.get("previous") === "none"
          ? null
          : Number(url.searchParams.get("previous"));
    if (url.searchParams.has("phase"))
      metricsPhase = url.searchParams.get("phase");
    if (url.searchParams.has("tokens"))
      metricsOutput =
        url.searchParams.get("tokens") === "none"
          ? null
          : Number(url.searchParams.get("tokens"));
    for (const client of metricClients) {
      if (metricsOffline) client.end();
      else pushMetrics(client);
    }
    return json(res, { metricsPush, metricsOffline, metricsOutput });
  }
  if (p === "/app/generation-metrics/events") {
    if (metricsOffline)
      return json(res, { error: "isolated disconnected stream" }, 503);
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
    });
    if (!metricsPush)
      return res.end('data: {"type":"metrics:unsupported"}\n\n');
    res.write('data: {"type":"metrics:ready"}\n\n');
    pushMetrics(res);
    metricClients.add(res);
    res.on("close", () => metricClients.delete(res));
    return;
  }
  if (p === "/__qa/group-history") {
    if (url.searchParams.has("count"))
      historyCount = Math.min(
        2000,
        Math.max(0, Number(url.searchParams.get("count")) || 0),
      );
    if (url.searchParams.has("fail"))
      historyFailure = url.searchParams.get("fail") === "1";
    return json(res, { count: historyCount });
  }
  if (p === "/__qa/state") {
    phase = Number(url.searchParams.get("phase"));
    if (url.searchParams.has("speed"))
      speedFixture = url.searchParams.get("speed") === "1";
    for (const row of logs())
      event({ type: "task:message", payload: { ...row, chat_session_id: S } });
    event({
      type: phase >= 3 ? "task:completed" : "chat:message_created",
      payload: { task_id: T, chat_session_id: S },
    });
    return json(res, { phase });
  }
  if (p === "/app/session")
    return json(res, {
      user: {
        id: "qa-user",
        name: "隔离验证",
        email: "fixture@example.invalid",
      },
    });
  if (p === "/app/events") {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write('data: {"type":"auth_ack"}\n\n');
    clients.add(res);
    res.on("close", () => clients.delete(res));
    return;
  }
  if (hourlyGatewayMode && p === "/api/me")
    return json(res, { id: "qa-user", name: "Isolated member" });
  if (p === "/api/workspaces")
    return json(res, [
      { id: W, name: "隔离界面验证（非真实业务）", slug: "fixture" },
    ]);
  if (p === "/api/agents") return json(res, agents);
  if (/^\/api\/agents\/[^/]+\/skills$/.test(p))
    return json(res, [
      {
        id: "fixture-skill",
        name: "稳定技能",
        description: "已加载的技能资料",
        enabled: true,
      },
    ]);
  if (/^\/api\/agents\/[^/]+\/mcp-servers$/.test(p))
    return json(res, [
      {
        id: "fixture-mcp",
        name: "稳定工具",
        transport: "stdio",
        enabled: true,
      },
    ]);
  if (p.startsWith("/api/agents/"))
    return json(
      res,
      p.endsWith("/tasks")
        ? [
            {
              id: T,
              status: phase >= 3 ? "completed" : "running",
              started_at: stamp,
              completed_at: phase >= 3 ? "2026-10-19T08:00:09Z" : null,
            },
          ]
        : agents.find((a) => a.id === p.split("/")[3]) || agents[0],
    );
  if (p === "/api/runtimes")
    return json(res, [
      {
        id: "runtime-fixture",
        daemon_id: "fixture-machine",
        name: "隔离运行时",
        status: "online",
        device_info: "fixture",
        provider: "fixture",
      },
    ]);
  if (p === "/api/squads")
    return json(res, [
      {
        id: fixtureSquad,
        name: "协作测试小队",
        leader_id: A,
        description: "完整小队读取与成员合并的隔离数据",
        member_count: 2,
      },
    ]);
  if (p === `/api/squads/${fixtureSquad}`)
    return json(res, {
      id: fixtureSquad,
      name: "协作测试小队",
      leader_id: A,
      description: "完整小队读取与成员合并的隔离数据",
      instructions: "队长协调，成员按需接续。",
    });
  if (p === `/api/squads/${fixtureSquad}/members`)
    return json(res, [
      { member_id: A, member_type: "agent", role: "规划" },
      { member_id: B, member_type: "agent", role: "开发" },
    ]);
  if (
    p === "/api/projects/project-fixture/resources" ||
    p.startsWith("/api/projects/project-fixture/resources/")
  ) {
    if (["POST", "PUT"].includes(req.method)) {
      let input = "";
      for await (const chunk of req) input += chunk;
      const data = JSON.parse(input);
      const existing = nativeResources.find((r) => p.endsWith("/" + r.id));
      if (existing) {
        Object.assign(existing, data);
        return json(res, existing);
      }
      const resource = {
        id: `native-resource-${nativeResources.length}`,
        ...data,
      };
      nativeResources.push(resource);
      return json(res, resource, 201);
    }
    return json(res, { resources: nativeResources });
  }
  if (issueCards === "compact" && p.startsWith("/api/issues/")) {
    const row = compactRows().find(
      (r) =>
        p.startsWith(`/api/issues/${r.id}`) ||
        p.startsWith(`/api/issues/${r.identifier}`),
    );
    if (row) {
      issueCardReads.push(p);
      if (issueCardStatus !== 200)
        return json(
          res,
          {
            error:
              issueCardStatus === 403
                ? "无权查看此 Issue"
                : issueCardStatus === 503
                  ? "服务暂不可用"
                  : "Issue 不存在",
          },
          issueCardStatus,
        );
      if (p.endsWith("/active-task")) {
        if (compactTaskStatus !== 200)
          return json(res, { error: "执行状态无权读取" }, compactTaskStatus);
        const index = compactRows().findIndex((r) => r.id === row.id);
        return json(res, {
          tasks:
            index < 2
              ? [
                  {
                    id: `issue-task-${index}`,
                    issue_id: row.id,
                    agent_id: index ? A : B,
                    status: compactRunning ? "running" : "completed",
                  },
                ]
              : index === 2
                ? [
                    {
                      id: "queued-issue-task",
                      issue_id: row.id,
                      agent_id: A,
                      status: "queued",
                    },
                  ]
                : [],
        });
      }
      if (p.endsWith("/comments"))
        return json(res, [
          {
            id: "compact-comment",
            author_type: "agent",
            author_id: A,
            content: "检查报告已提交，等待审核。",
            created_at: stamp,
          },
        ]);
      if (p.endsWith("/pull-requests")) return json(res, { pull_requests: [] });
      return json(res, row);
    }
  }
  if (
    issueCards &&
    (p.startsWith(`/api/issues/${fixtureIssue}`) ||
      p.startsWith("/api/issues/FIXTURE-42"))
  ) {
    issueCardReads.push(p);
    if (issueCardStatus !== 200)
      return json(
        res,
        {
          error: issueCardStatus === 403 ? "无权查看此 Issue" : "Issue 不存在",
        },
        issueCardStatus,
      );
    if (p.endsWith("/pull-requests")) return json(res, { pull_requests: [] });
    if (p.endsWith("/active-task")) return json(res, { tasks: [] });
    if (p.endsWith("/comments"))
      return json(res, [
        {
          id: "issue-comment-fixture",
          author_type: "agent",
          author_id: A,
          content: "检查报告已提交，等待审核。",
          created_at: stamp,
        },
      ]);
    return json(res, {
      id: fixtureIssue,
      identifier: "FIXTURE-42",
      title: "检查邮箱注册登录流程",
      description: "隔离 Issue 卡片验证，不创建真实任务。",
      workspace_id: W,
      status: "in_review",
      priority: "none",
      assignee_id: A,
      assignee_type: "agent",
      project_id: "project-fixture",
      created_at: stamp,
      updated_at: stamp,
    });
  }
  if (p === "/api/issues/search")
    return json(res, [
      {
        id: fixtureIssue,
        identifier: "FIXTURE-TOOLS",
        title: "GitHub PAT 与 Vercel 凭据位置",
        workspace_id: W,
      },
    ]);
  if (p === `/api/issues/${fixtureIssue}`)
    return json(res, {
      id: fixtureIssue,
      identifier: "FIXTURE-TOOLS",
      title: "工具库凭据位置",
      workspace_id: W,
      description: "仅为隔离测试说明，不含凭据。",
    });
  if (p === "/api/projects/project-fixture")
    return json(res, { id: "project-fixture", title: "隔离验证项目" });
  if (p === "/api/projects")
    return json(res, {
      projects: [
        {
          id: "project-fixture",
          title: "隔离验证项目",
          description: "无真实写入",
          status: "active",
          issue_count: 1,
          done_count: 0,
          updated_at: stamp,
        },
      ],
    });
  if (p === "/api/autopilots")
    return json(res, { autopilots: automationList(), total: 2 });
  if (p.startsWith("/api/autopilots/")) {
    if (automationDenied) return json(res, { error: "denied" }, 403);
    const id = p.split("/")[3];
    return json(res, {
      autopilot: automationList().find((a) => a.id === id),
      triggers: [
        {
          id: "schedule-fixture",
          kind: "schedule",
          cron_expression: "0 9 * * *",
          timezone: "Asia/Shanghai",
          enabled: true,
        },
      ],
    });
  }
  if (p === "/api/issues")
    return json(
      res,
      url.searchParams.get("assignee_types") === "squad"
        ? {
            issues: [
              {
                project_id: "project-fixture",
                assignee_type: "squad",
                assignee_id: fixtureSquad,
              },
            ],
            total: 1,
          }
        : { issues: [], total: 0 },
    );
  if (historySpeed && p === "/app/groups" && historyListDelay)
    await new Promise((r) => setTimeout(r, historyListDelay));
  if (
    p === "/app/groups" ||
    p === "/app/groups/links" ||
    p === `/app/groups/${G}` ||
    p === `/app/groups/${G}/squads` ||
    p === `/app/groups/${G}/bind-resources`
  ) {
    let data = {};
    if (["POST", "PATCH"].includes(req.method)) {
      let input = "";
      for await (const part of req) input += part;
      data = JSON.parse(input || "{}");
    }
    if (p === `/app/groups/${G}` && req.method === "PATCH") {
      groupSettingsWrites.push(data);
      if (groupSaveStatus !== 200)
        return json(
          res,
          { error: "隔离验证：群设置暂时无法保存" },
          groupSaveStatus,
        );
    }
    try {
      const value = await groupStore.handle({
        endpoint: p,
        method: req.method,
        data,
        user: "qa-user",
        workspace: W,
        upstream: async (endpoint, init) => {
          const response = await fetch(
            `http://127.0.0.1:4484${endpoint}`,
            init,
          );
          if (!response.ok)
            throw Object.assign(Error("fixture upstream"), {
              status: response.status,
            });
          return response.json();
        },
      });
      if (p === "/app/groups" && req.method === "GET")
        value.data = value.data.map((g) => ({
          ...g,
          work_states: phase >= 3 ? [] : ["running"],
        }));
      return json(res, value.data, value.status);
    } catch (e) {
      return json(res, { error: e.message }, e.status || 500);
    }
  }
  if (p === `/app/groups/${G}/conversation`) {
    if (historySpeed || syncMedia) {
      historySpeedReads.push({ path: req.url, at: Date.now(), kind: "group" });
      if (groupHistoryDelay)
        await new Promise((r) => setTimeout(r, groupHistoryDelay));
      if (groupHistoryStatus !== 200)
        return json(res, { error: "群记录无权查看" }, groupHistoryStatus);
    }
    const current = (
      await groupStore.handle({
        endpoint: `/app/groups/${G}`,
        method: "GET",
        data: {},
        user: "qa-user",
        workspace: W,
      })
    ).data;
    if (automationEnabled && !automationDenied)
      for (const binding of current.automations || [])
        if (binding.enabled && !fixtureDeliveries.has(binding.id))
          fixtureDeliveries.set(binding.id, {
            id: "delivery-" + binding.id,
            seq: 100 + fixtureDeliveries.size,
            role: "assistant",
            speaker: automationList().find((a) => a.id === binding.id)?.title,
            agent_id: A,
            content:
              binding.id === AP1
                ? "今日新闻：隔离日报完整报告。"
                : "本周项目总结：隔离周报完整报告。",
            created_at: new Date().toISOString(),
            message_kind: "automation_report",
            automation: {
              id: binding.id,
              title: "隔离报告",
              run_id: "run-" + binding.id,
              status: "completed",
              issue_id: binding.id === AP1 ? fixtureIssue : null,
            },
          });
    const conversation = {
      backend: "issue",
      phase: "ready",
      issue_id: "issue-fixture",
      identifier: "FIXTURE-1",
      messages: [
        ...(richComposer
          ? operations.groupPosts.map((message, i) => ({
              id: "rich-post-" + i,
              seq: 200 + i,
              role: "user",
              speaker: "我",
              content: message.content,
              agent_id: message.agent_id,
              reply_to: message.reply_to,
              quoted_message: message.reply_to
                ? {
                    id: message.reply_to,
                    speaker: "Mika",
                    content: "我已核对布局。",
                  }
                : null,
              created_at: stamp,
              attachments: inlineComposer
                ? uploadedFiles.filter((f) =>
                    message.attachment_ids?.includes(f.id),
                  )
                : message.attachment_ids?.length
                  ? [files[0]]
                  : [],
            }))
          : []),
        ...[...fixtureDeliveries.values()].filter(() => !automationDenied),
        ...(queueScope === "group"
          ? [
              {
                id: "queued-group-message",
                seq: 4,
                role: "user",
                speaker: "我",
                content: "待编辑的群聊消息",
                agent_id: B,
                created_at: stamp,
                turn_id: GT,
                attachments: [files[1]],
              },
            ]
          : []),
        {
          id: richComposer ? richSource : "g1",
          seq: 1,
          role: "assistant",
          agent_id: A,
          speaker: "Mika",
          content:
            issueCards === "plain"
              ? issueResultText
              : handoffMode === "none"
                ? "我已核对布局。"
                : `我已核对布局。[@hermes-researcher](mention://agent/${B}) 请接续检查。`,
          created_at: stamp,
          comment_id: "c1",
          handoffs: handoffs(),
        },
        {
          id: "g2",
          seq: 2,
          role: "user",
          speaker: "我",
          content: longMessages
            ? "用户长消息：" +
              "聊天气泡应按正文展开并允许较长的文本行。".repeat(60)
            : "@hermes-researcher 请接续检查附件。",
          created_at: stamp,
          comment_id: "c2",
        },
        ...(issueCards === "stream" || (liveFeedback && phase < 3)
          ? []
          : [
              {
                id: "g3",
                seq: 3,
                role: "assistant",
                agent_id: B,
                speaker: "hermes-researcher",
                content: liveFeedback
                  ? "处理完成，已交付。"
                  : issueCards === "compact"
                    ? compactResultText
                    : issueCards === "saved"
                      ? issueResultText
                      : longMessages
                        ? longReply()
                        : "这是隔离界面数据，真实跨 Agent 接续另行验证。",
                ...(contextUsageMode ||
                liveFeedback ||
                issueCards === "saved" ||
                issueCards === "compact" ||
                longMessages ||
                (metricsPush && phase >= 3)
                  ? {
                      task_id: T,
                      source_session_id: S,
                      turn_id: "fixture-active-turn",
                    }
                  : {}),
                attachments: [...files.slice(0, 3), ...files.slice(6)],
                created_at: stamp,
                comment_id: "c3",
              },
            ]),
      ],
      automation_access: Object.fromEntries(
        [...fixtureDeliveries.keys()].map((id) => [id, !automationDenied]),
      ),
      draft_restores:
        queueScope === "group" && !groupQueued && !groupDraftConsumed
          ? [
              {
                id: GT,
                content: "待编辑的群聊消息",
                attachments: [files[1]],
                agent_id: B,
                project_id: null,
                preparation_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
              },
            ]
          : [],
      turns:
        queueScope === "group"
          ? [
              {
                id: GT,
                user_entry: "queued-group-message",
                agent_id: B,
                state: groupQueued ? "queued" : "cancelled",
                edited: !groupQueued,
              },
            ]
          : [
              {
                id: "fixture-active-turn",
                user_entry: "g2",
                task_id: T,
                session_id: S,
                agent_id: B,
                state: phase >= 3 ? "completed" : "running",
              },
            ],
      memory: { pinned: "隔离测试", revision: 1, items: [] },
    };
    if (navigationMode && handoffMode === "none") {
      const all = navigationRows(),
        after = Number(url.searchParams.get("after") || 0),
        before = Number(
          url.searchParams.get("before") || Number.MAX_SAFE_INTEGER,
        ),
        through = Number(url.searchParams.get("through") || navigationCount),
        limit = Number(url.searchParams.get("limit") || 20),
        forward = url.searchParams.has("after");
      const filtered = all.filter((m) =>
          forward ? m.seq > after && m.seq <= through : m.seq < before,
        ),
        selected = forward ? filtered.slice(0, limit) : filtered.slice(-limit);
      Object.assign(conversation, {
        messages: selected,
        turns: [],
        draft_restores: [],
        latest_seq: navigationCount,
        has_more: filtered.length > limit,
        next_before:
          !forward && filtered.length > limit ? selected[0].seq : null,
        next_after:
          forward && filtered.length > limit ? selected.at(-1).seq : null,
      });
    }
    if (historyCount) {
      const forward = url.searchParams.has("after");
      if (forward && historyFailure) {
        historyFailure = false;
        return json(res, { error: "隔离验证：补页读取暂时失败" }, 503);
      }
      const before = Number(
          url.searchParams.get("before") || Number.MAX_SAFE_INTEGER,
        ),
        after = Number(url.searchParams.get("after") || 0);
      const through = Number(url.searchParams.get("through") || historyCount),
        limit = Math.min(100, Number(url.searchParams.get("limit") || 50));
      const all = Array.from({ length: historyCount }, (_, i) => ({
        id: `offline-${i + 1}`,
        seq: i + 1,
        role: "user",
        speaker: "我",
        content: `离线补页验证 #${i + 1}`,
        comment_id: `saved-${i + 1}`,
        created_at: stamp,
      }));
      const raw = all.filter((row) =>
        forward ? row.seq > after && row.seq <= through : row.seq < before,
      );
      if (!forward) raw.reverse();
      const selected = raw.slice(0, limit);
      if (!forward) selected.reverse();
      conversation.messages = selected;
      conversation.turns = [];
      conversation.latest_seq = historyCount;
      conversation.has_more = raw.length > limit;
      conversation.next_before =
        !forward && raw.length > limit ? selected[0].seq : null;
      conversation.next_after =
        forward && raw.length > limit ? selected.at(-1).seq : null;
    }
    return json(res, conversation);
  }

  if (p === `/app/groups/${G}`)
    return json(res, { ...group, work_states: phase >= 3 ? [] : ["running"] });
  if (p.startsWith("/app/groups/")) return json(res, {});
  if (p === "/app/project-views") return json(res, {});
  if (p === "/app/chat-overview")
    return json(res, [
      {
        kind: "system",
        id: "projects",
        title: "项目号",
        summary: "隔离验证项目动态",
        at: stamp,
      },
    ]);
  if (p === "/api/chat/pending-tasks")
    return json(res, {
      tasks:
        phase >= 3
          ? []
          : [{ task_id: T, chat_session_id: S, status: "running" }],
    });
  const mediaMatch = p.match(/^\/app\/attachments\/([\da-f-]+)\/media$/);
  if (mediaMatch) {
    const file = files.find((f) => f.id === mediaMatch[1]);
    if (!file || !file.filename.startsWith("preview."))
      return json(res, { error: "媒体不可用" }, 403);
    const content = file.content_type.startsWith("video") ? video : audio;
    const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    const start = Number(range?.[1] || 0),
      end = range?.[2]
        ? Math.min(Number(range[2]), content.length - 1)
        : content.length - 1;
    if (start >= content.length || start > end) {
      res.writeHead(416, { "Content-Range": `bytes */${content.length}` });
      return res.end();
    }
    res.writeHead(range ? 206 : 200, {
      "Content-Type": file.content_type,
      "Accept-Ranges": "bytes",
      "Content-Length": end - start + 1,
      ...(range
        ? { "Content-Range": `bytes ${start}-${end}/${content.length}` }
        : {}),
    });
    return res.end(content.subarray(start, end + 1));
  }
  if (navigationMode && p === `/api/chat/sessions/${S}/messages/page`) {
    if (performanceMode && performanceHistoryStatus !== 200)
      return json(res, { error: "隔离历史读取失败" }, performanceHistoryStatus);
    const all = navigationRows(),
      limit = Number(url.searchParams.get("limit") || 20),
      before = url.searchParams.get("before_id"),
      index = before ? all.findIndex((m) => m.id === before) : all.length,
      rows = all.slice(Math.max(0, index - limit), index);
    return json(res, {
      messages: rows,
      has_more: index > limit,
      next_cursor:
        index > limit
          ? { id: rows[0].id, created_at: rows[0].created_at }
          : null,
      limit,
    });
  }
  if (historySpeed && p === `/api/chat/sessions/${S}/messages/page`) {
    historySpeedReads.push({ path: req.url, at: Date.now(), kind: "direct" });
    const limit = Number(url.searchParams.get("limit") || 50);
    const all = Array.from({ length: directHistoryCount }, (_, i) => ({
      id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      chat_session_id: S,
      role: "user",
      content: `单聊分页记录 #${i + 1}`,
      created_at: `2026-10-22T00:00:00.${String(i + 1).padStart(9, "0")}Z`,
    }));
    const before = url.searchParams.get("before_id");
    const index = before ? all.findIndex((m) => m.id === before) : all.length;
    const rows = all.slice(Math.max(0, index - limit), index),
      hasMore = index > limit;
    const response = {
      messages: rows,
      has_more: hasMore,
      next_cursor: hasMore
        ? { id: rows[0].id, created_at: rows[0].created_at }
        : null,
      limit,
    };
    if (directHistoryDelay)
      await new Promise((r) => setTimeout(r, directHistoryDelay));
    return directHistoryStatus === 200
      ? json(res, response)
      : json(res, { error: "聊天记录无权查看" }, directHistoryStatus);
  }
  if (p === "/api/chat/sessions") return json(res, [session]);
  if (p.endsWith("/messages/page"))
    return json(res, { messages: messages(), has_more: false, limit: 50 });
  if (p.endsWith("/pending-task"))
    return json(
      res,
      phase >= 3
        ? { supports_queue: true }
        : {
            task_id: T,
            status: "running",
            supports_queue: true,
            ...(queueScope === "direct" && nativeQueued
              ? {
                  queued_tasks: [
                    {
                      task_id: QT,
                      message_id: QM,
                      content: "待编辑的私聊消息",
                      status: "queued",
                      created_at: stamp,
                    },
                  ],
                }
              : {}),
          },
    );
  if (p.endsWith("/draft-restores"))
    return json(res, { restores: nativeRestores });
  if (liveFeedback && p === `/api/tasks/${T}/messages`) {
    const since = Number(url.searchParams.get("since") ?? -1);
    feedbackReads.push({ at: Date.now(), since, delay: feedbackDelay });
    const rows = feedbackRows.filter((row) => row.seq > since);
    if (feedbackDelay)
      await new Promise((resolve) => setTimeout(resolve, feedbackDelay));
    if (feedbackStatus !== 200)
      return json(res, { error: "任务无权查看" }, feedbackStatus);
    return json(res, rows);
  }
  if (p.startsWith("/api/tasks/")) return json(res, logs());
  if (p.startsWith("/api/attachments/")) {
    const file = [...files, ...uploadedFiles].find((f) => p.includes(f.id));
    if (syncMedia) {
      historySpeedReads.push({
        path: req.url,
        at: Date.now(),
        kind: "attachment",
      });
      if (attachmentStatus !== 200)
        return json(res, { error: "附件无权访问" }, attachmentStatus);
    }
    if (!file || file.filename === "denied.md")
      return json(res, { error: "Forbidden" }, 403);
    if (p === `/api/attachments/${file.id}`) return json(res, file);
    let value;
    if (file.content_type.startsWith("image/")) value = image;
    else if (file.filename === "report.md")
      value =
        "# 隔离预览报告\n\n- 正文完整\n- 链接：[文档](https://example.com)\n\n```js\nconsole.log('preview');\n```";
    else if (file.filename === "sandbox.html")
      value =
        '<!doctype html><h1>HTML 隔离预览</h1><p id="result">checking</p><script>let results=[];try{parent.document.body.dataset.sandboxAttack="bad";results.push("DOM accessible")}catch(e){results.push("DOM blocked")}try{parent.localStorage.getItem("secret");results.push("storage accessible")}catch(e){results.push("storage blocked")}try{top.location.href="https://example.invalid/escape";results.push("navigation attempted")}catch(e){results.push("navigation blocked")}document.getElementById("result").textContent=results.join(" · ");</script>';
    else value = "fixture download";
    res.writeHead(200, {
      "Content-Type": file.content_type,
      ...(p.endsWith("download")
        ? { "Content-Disposition": `attachment; filename="${file.filename}"` }
        : {}),
    });
    return res.end(value);
  }
  if (p.startsWith("/api/") || p.startsWith("/app/")) return json(res, []);
  try {
    const file = p === "/" || !path.extname(p) ? "index.html" : p.slice(1);
    if (file.includes("..")) return json(res, {}, 404);
    const content = await readFile(
      path.join(
        root,
        fixtureView === "before" ? ".local/flicker-before-dist" : qaDist,
        file,
      ),
    );
    res.writeHead(200, {
      "Content-Type": file.endsWith(".js")
        ? "text/javascript"
        : file.endsWith(".css")
          ? "text/css"
          : file.endsWith(".svg")
            ? "image/svg+xml"
            : "text/html",
    });
    res.end(content);
  } catch {
    json(res, {}, 404);
  }
});
server.listen(4484, "127.0.0.1", () =>
  console.log("Isolated UI fixture: http://127.0.0.1:4484 (no upstream)"),
);
process.on("SIGTERM", async () => {
  server.closeAllConnections();
  for (const c of clients) c.end();
  for (const c of metricClients) c.end();
  server.close();
  await rm(fixtureDir, { recursive: true, force: true });
});
