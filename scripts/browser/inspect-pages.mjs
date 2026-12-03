const fs = await import("node:fs/promises");
const root = new URL("../../", import.meta.url).pathname;
const task = await taskSpace("agent-chat-sol-prototype-20261018");
const page = task.page("p1");
await page.goto("http://127.0.0.1:4481/");
const cases = [
  ["chat-原型1", 1586, 992, "/chat/groups/fruit"],
  ["chat-原型2", 1586, 992, "/chat/direct/frontend"],
  ["智能体-1", 1672, 941, "/agents"],
  ["智能体-2", 1672, 941, "/agents/frontend"],
  ["智能体-3", 1672, 941, "/agents/frontend/config"],
  ["工具-1", 1672, 941, "/tools/mcp"],
  ["工具-2", 1672, 941, "/tools/mcp/github"],
  ["工具-3", 1672, 941, "/tools/skills/playwright-cli"],
  ["工作台-1", 1672, 941, "/workspace/projects"],
  ["工作台-2", 1672, 941, "/workspace/issues"],
  ["工作台-3", 1672, 941, "/workspace/automations"],
  ["运行时-1", 1672, 941, "/runtimes/Claude"],
  ["统计-1", 1652, 952, "/statistics/usage"],
  ["统计-2", 1679, 937, "/statistics/quota"],
  ["自动化号-1", 1672, 941, "/chat/system/automations"],
  ["项目号-1", 1672, 941, "/chat/system/projects"],
  ["项目号-2", 1672, 941, "/chat/system/projects/fruit"],
  ["窄屏聊天", 375, 812, "/chat/direct/frontend"],
  ["窄屏智能体", 375, 812, "/agents/frontend"],
  ["窄屏统计", 375, 812, "/statistics/usage"],
];
await page.evaluate(() => {
  const frame = document.createElement("iframe");
  frame.id = "qa-frame";
  frame.style.cssText = "position:fixed;top:0;left:0;z-index:9999;border:0";
  document.body.appendChild(frame);
});
const results = [];
for (let index = 0; index < cases.length; index++) {
  const [name, width, height, path] = cases[index];
  await page.evaluate(
    ({ width, height, path, index }) => {
      const frame = document.getElementById("qa-frame");
      frame.width = width;
      frame.height = height;
      frame.src = `/?qa=${index}#${path}`;
    },
    { width, height, path, index },
  );
  await page.waitForFunction(
    ({ path }) => {
      const frame = document.getElementById("qa-frame");
      return (
        frame.contentWindow?.location.hash === "#" + path &&
        !!frame.contentDocument?.querySelector(".app-shell")
      );
    },
    { path },
    { timeout: 10000 },
  );
  const result = await page.evaluate(() => {
    const f = document.getElementById("qa-frame"),
      d = f.contentDocument,
      w = f.contentWindow;
    const widths = {};
    for (const sel of [".primary-nav", ".secondary", "main", ".chat-drawer"]) {
      const el = d.querySelector(sel);
      if (el) widths[sel] = Math.round(el.getBoundingClientRect().width);
    }
    return {
      viewport: [w.innerWidth, w.innerHeight],
      documentOverflow: d.documentElement.scrollWidth > w.innerWidth,
      mainOverflow:
        d.querySelector("main").scrollWidth >
        d.querySelector("main").clientWidth + 1,
      headings: [...d.querySelectorAll("main h1,main h2")]
        .map((el) => el.textContent)
        .slice(0, 8),
      widths,
      hasContent: d.querySelector("main").textContent.length > 10,
    };
  });
  results.push({ name, path, expectedViewport: [width, height], ...result });
  console.log(name, JSON.stringify(result));
}
await page.evaluate(() => document.getElementById("qa-frame").remove());
await fs.writeFile(
  `${root}output/prototype/page-inspection.json`,
  JSON.stringify(
    {
      date: new Date().toISOString(),
      method:
        "same-origin iframe at original reference dimensions; DOM geometry only, not screenshot QA",
      results,
    },
    null,
    2,
  ),
);
