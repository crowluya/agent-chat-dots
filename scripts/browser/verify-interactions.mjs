// Run with: ego-browser nodejs -e 'await import("file:///absolute/repo/scripts/browser/verify-interactions.mjs")'
// Uses only this prototype origin and its demo objects. It does not call Multica.
const fs = await import("node:fs/promises");
const root = new URL("../../", import.meta.url).pathname;
const task = await taskSpace("agent-chat-sol-prototype-20261018");
const page = task.page("p1");
const origin = "http://127.0.0.1:4481";
const results = [];
const check = (name, value, detail) => {
  results.push({ name, passed: !!value, detail });
  console.log(`${value ? "PASS" : "FAIL"} ${name}`, detail || "");
  if (!value) throw new Error(name);
};
const read = (fn) => page.evaluate(fn);
const goto = async (path) => {
  await page.goto(`${origin}/#${path}`);
  await page.waitForSelector("#main-content", { state: "visible" });
};
try {
  await goto("/agents");
  const previous = await page.evaluate(() =>
    Object.fromEntries(
      Object.entries(localStorage).filter(([key]) =>
        key.startsWith("acs-prototype-v1:"),
      ),
    ),
  );
  await fs.writeFile(
    `${root}output/prototype/pre-test-state.json`,
    JSON.stringify(previous),
  );
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage))
      if (key.startsWith("acs-prototype-v1:")) localStorage.removeItem(key);
  });
  await page.reload();
  check(
    "agent empty selection",
    await read(() =>
      document
        .querySelector("main")
        ?.textContent.includes("选择一个智能体查看详情"),
    ),
  );
  await page.fill(".sidebar-search input", "前端");
  check(
    "agent search filters list",
    await read(() => document.querySelectorAll(".agent-select").length === 1),
  );
  await page.fill(".sidebar-search input", "不存在的搜索内容");
  check(
    "agent search empty feedback",
    await read(() =>
      document.querySelector(".list-empty")?.textContent.includes("没有匹配"),
    ),
  );
  await page.fill(".sidebar-search input", "");
  await page.click(".sidebar-heading button");
  await page.fill('dialog input[name="name"]', "交互验证 Agent");
  await page.fill(
    'dialog textarea[name="desc"]',
    "用于验证创建、编辑、刷新持久化",
  );
  await page.fill('dialog textarea[name="prompt"]', "验证 Prompt 已保存");
  await page.click('dialog button[type="submit"]');
  await page.waitForSelector(".agent-detail-header", { state: "visible" });
  check(
    "create agent navigates to detail",
    await read(() =>
      document
        .querySelector(".agent-detail-header")
        ?.textContent.includes("交互验证 Agent"),
    ),
  );
  check(
    "agent prompt persisted",
    await read(() =>
      document
        .querySelector(".agent-grid")
        ?.textContent.includes("验证 Prompt 已保存"),
    ),
  );
  await page.reload();
  check(
    "agent survives refresh",
    await read(() =>
      document
        .querySelector(".agent-detail-header")
        ?.textContent.includes("交互验证 Agent"),
    ),
  );
  await page.click('button:text-is("编辑配置")');
  await page.waitForSelector(".tabs", { state: "visible" });
  await page.click('button:text-is("编辑配置")');
  check(
    "edit dialog opens",
    await read(() => !!document.querySelector("dialog[open]")),
  );
  await page.keyboard.press("Escape");
  check(
    "Escape dismisses dialog",
    await read(() => !document.querySelector("dialog[open]")),
  );
  await goto("/chat/groups/fruit");
  await page.click('button[aria-label="关闭详情"]');
  const marker = `聊天验证-${Date.now()}`;
  await page.fill('textarea[aria-label="消息内容"]', marker);
  await page.click('button[aria-label="发送消息"]');
  check(
    "message appended locally",
    await page.evaluate(
      (text) => document.querySelector(".messages")?.textContent.includes(text),
      marker,
    ),
  );
  await page.reload();
  check(
    "message survives reload",
    await page.evaluate(
      (text) => document.querySelector(".messages")?.textContent.includes(text),
      marker,
    ),
  );
  await page.click('button[aria-label="提及智能体"]');
  await page.click("dialog .selection-row:first-child");
  check(
    "mention inserts selected agent",
    await read(() =>
      document
        .querySelector('textarea[aria-label="消息内容"]')
        .value.includes("@产品助手"),
    ),
  );
  await page.click('button[aria-label="关联上下文"]');
  await page.click("dialog .selection-row:first-child");
  check(
    "context inserts issue reference",
    await read(() =>
      document
        .querySelector('textarea[aria-label="消息内容"]')
        .value.includes("Issue #1024"),
    ),
  );
  await page.setInputFiles('input[type="file"]', `${root}README.md`);
  check(
    "attachment selection visible",
    await read(() =>
      document
        .querySelector(".pending-files")
        ?.textContent.includes("README.md"),
    ),
  );
  await page.click('button[aria-label="移除README.md"]');
  check(
    "attachment removable",
    await read(() => !document.querySelector(".pending-files")),
  );
  await page.click('button[aria-label="测试 Agent群内设置"]');
  await page.click('dialog button:has-text("设为队长")');
  check(
    "group captain updates",
    await read(() =>
      document
        .querySelector(".captain-line")
        ?.textContent.includes("测试 Agent"),
    ),
  );
  await page.click('button:text-is("＋ 关联项目")');
  await page.click("dialog .selection-row:nth-child(2)");
  await page.click('dialog button:text-is("完成")');
  check(
    "project association added",
    await read(() =>
      document.querySelector(".chat-drawer")?.textContent.includes("Rumpel"),
    ),
  );
  await page.reload();
  check(
    "group settings persist",
    await read(
      () =>
        document
          .querySelector(".captain-line")
          ?.textContent.includes("测试 Agent") &&
        document.querySelector(".chat-drawer")?.textContent.includes("Rumpel"),
    ),
  );
  await goto("/chat/groups/team");
  check(
    "group settings isolated",
    await read(
      () =>
        !document.querySelector(".chat-drawer")?.textContent.includes("Rumpel"),
    ),
  );
  await goto("/workspace/issues");
  await page.selectOption('select[aria-label="Issue 状态筛选"]', "in_review");
  check(
    "status filter only review",
    await read(() =>
      [...document.querySelectorAll(".issue-table-row")].every((el) =>
        el.textContent.includes("待审核"),
      ),
    ),
  );
  await page.selectOption('select[aria-label="Issue 状态筛选"]', "all");
  await page.click(".issue-table-row:first-of-type");
  await page.selectOption(
    "dialog .issue-properties label:first-child select",
    "in_review",
  );
  await page.fill("dialog textarea", "本地评论交互验证");
  await page.click('dialog button[type="submit"]');
  check(
    "comment appended",
    await read(() =>
      document
        .querySelector(".issue-comments")
        ?.textContent.includes("本地评论交互验证"),
    ),
  );
  await page.keyboard.press("Escape");
  check(
    "updated issue reflected in list",
    await read(() =>
      document
        .querySelector(".issue-table-row")
        ?.textContent.includes("待审核"),
    ),
  );
  await page.click('.page-heading button:has-text("新建")');
  await page.fill('dialog input[name="title"]', "表单创建验证 Issue");
  await page.click('dialog button[type="submit"]');
  check(
    "new issue detail opens",
    await read(() =>
      document
        .querySelector(".issue-dialog h1")
        ?.textContent.includes("表单创建验证 Issue"),
    ),
  );
  await page.keyboard.press("Escape");
  await goto("/tools/mcp");
  await page.selectOption('select[aria-label="工具状态筛选"]', "no");
  check(
    "tool status filter",
    await read(() => document.querySelectorAll(".tool-table-row").length === 2),
  );
  await goto("/tools/mcp/github");
  await page.click('.tool-hero button:has-text("测试连接")');
  check(
    "connection test does not fake success",
    await read(() =>
      document
        .querySelector("dialog")
        ?.textContent.includes("尚未连接真实后端"),
    ),
  );
  await page.keyboard.press("Escape");
  await page.click('.tool-hero button:text-is("配置")');
  await page.fill('dialog input[name="url"]', "https://example.org/demo-mcp");
  await page.click('dialog button[type="submit"]');
  await page.click('.tool-hero button:text-is("配置")');
  check(
    "tool config draft persists",
    await read(
      () =>
        document.querySelector('dialog input[name="url"]').value ===
        "https://example.org/demo-mcp",
    ),
  );
  await page.keyboard.press("Escape");
  await goto("/tools/skills/playwright-cli");
  await page.click('.tool-hero button:text-is("编辑")');
  await page.fill(
    'dialog textarea[name="content"]',
    "# 本地技能草稿\n验证编辑与读回。",
  );
  await page.click('dialog button[type="submit"]');
  await page.click('.tool-hero button:has-text("查看内容")');
  check(
    "skill content edit readback",
    await read(() =>
      document
        .querySelector(".skill-content")
        ?.textContent.includes("本地技能草稿"),
    ),
  );
  await page.keyboard.press("Escape");
  await goto("/statistics/usage");
  const initialMetric = await read(
    () => document.querySelector(".stats-metrics h2")?.textContent,
  );
  await page.selectOption('select[aria-label="统计时间范围"]', "7");
  check(
    "time range updates metrics",
    initialMetric !==
      (await read(
        () => document.querySelector(".stats-metrics h2")?.textContent,
      )),
  );
  await page.selectOption('select[aria-label="趋势粒度"]', "week");
  check(
    "chart granularity updates bars",
    await read(() => document.querySelectorAll(".bar").length === 1),
  );
  const downloadPromise = page.waitForEvent("download", { timeout: 10000 });
  await page.click('button[aria-label="导出用量 CSV"]');
  const download = await downloadPromise;
  await download.saveAs(`${root}output/prototype/usage-export.csv`);
  const csv = await fs.readFile(
    `${root}output/prototype/usage-export.csv`,
    "utf8",
  );
  check(
    "CSV contains actual exported demo rows",
    csv.includes("原型演示") && csv.includes("产品助手"),
  );
  await page.click(".demo-tag");
  await page.click('dialog button:has-text("错误状态")');
  check(
    "error state displayed",
    await read(() =>
      document.querySelector("main")?.textContent.includes("暂时无法加载"),
    ),
  );
  await page.click('button:text-is("重新加载")');
  check(
    "error retry restores page",
    await read(() => !!document.querySelector(".stats-metrics")),
  );
  await goto("/runtimes/Claude");
  check(
    "runtime read only",
    await read(
      () =>
        !document.querySelector("main")?.textContent.includes("删除运行时") &&
        !document
          .querySelector(".runtime-sidebar")
          ?.textContent.includes("新建"),
    ),
  );
  await page.click('button:text-is("Tokens")');
  check(
    "runtime tokens chart opens",
    await read(() => !!document.querySelector(".token-chart")),
  );
  await goto("/statistics/quota");
  check(
    "quota deferred honestly",
    await read(() =>
      document
        .querySelector("main")
        ?.textContent.includes("额度与重置功能暂缓"),
    ),
  );
} catch (error) {
  console.log("Verification stopped:", error.message);
  results.push({ name: "exception", passed: false, detail: error.message });
}
const previous = JSON.parse(
  await fs.readFile(`${root}output/prototype/pre-test-state.json`, "utf8"),
);
await page.evaluate((data) => {
  for (const key of Object.keys(localStorage))
    if (key.startsWith("acs-prototype-v1:")) localStorage.removeItem(key);
  for (const [key, value] of Object.entries(data))
    localStorage.setItem(key, value);
}, previous);
await page.reload();
await fs.writeFile(
  `${root}output/prototype/interaction-results.json`,
  JSON.stringify(
    {
      date: new Date().toISOString(),
      browser: "ego-browser",
      scope: "front-end local demo only",
      results,
    },
    null,
    2,
  ),
);
console.log(
  JSON.stringify({
    passed: results.filter((r) => r.passed).length,
    failed: results.filter((r) => !r.passed).length,
  }),
);
