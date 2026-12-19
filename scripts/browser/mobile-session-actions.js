// npm run build
// node scripts/browser/chat-navigation-fixture.mjs --usage-hourly
// playwright-cli run-code --filename=scripts/browser/mobile-session-actions.js
async (browserPage) => {
  const context = await browserPage.context().browser().newContext({
    hasTouch: true,
    isMobile: true,
    locale: "zh-CN",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const base = "http://127.0.0.1:4485/#/";
  const button = (name) => page.getByRole("button", { name, exact: true });
  const check = (value, message) => {
    if (!value) throw Error(message);
  };
  const results = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const title =
    "项目发布复核 · Review of release notes and screenshots ".repeat(3);
  await page.route("**/api/chat/sessions?*", async (route) => {
    const response = await route.fetch();
    const sessions = await response.json();
    await route.fulfill({
      response,
      json: sessions.map((s) => ({ ...s, title })),
    });
  });
  try {
    for (const width of [360, 390, 430]) {
      await page.setViewportSize({ width, height: 844 });
      for (const [path, info] of [
        ["direct/33333333-3333-4333-8333-333333333333", "智能体信息"],
        ["groups/44444444-4444-4444-8444-444444444444", "群信息"],
      ]) {
        await page.goto(base + "chat/" + path);
        await page.locator(".chat-header .chat-heading-label").waitFor();
        const tap = async (name) => {
          const control = button(name);
          const hit = await control.evaluate((node) => {
            const r = node.getBoundingClientRect();
            return (
              r.left >= 0 &&
              r.right <= innerWidth &&
              r.width >= 44 &&
              r.height >= 44 &&
              node.contains(
                document.elementFromPoint(
                  r.x + r.width / 2,
                  r.y + r.height / 2,
                ),
              )
            );
          });
          check(hit, width + " missed " + name);
          await control.tap();
        };
        await tap("会话更多操作");
        const menu = page.getByRole("dialog", { name: "会话操作" });
        await menu.waitFor();
        if (path.startsWith("direct")) {
          check(
            (await menu.innerText()).includes(title.trim()),
            "long title missing",
          );
        }
        await button("浏览运行时文件").tap();
        await button("关闭文件面板").tap();
        await tap("会话更多操作");
        await button("远程桌面").tap();
        await button("关闭远程桌面").tap();
        await tap("任务回传设置");
        await page.locator(".result-options").waitFor();
        check(
          await page
            .locator(".result-options p")
            .evaluateAll((ps) =>
              ps.every((p) => p.scrollWidth <= p.clientWidth),
            ),
          "monitor text clipped",
        );
        await button("关闭弹窗").tap();
        await tap(info);
        await page.locator(".chat-drawer").waitFor();
        await button("关闭信息抽屉").tap();
        if (path.startsWith("groups")) {
          const record = page.getByLabel("群记录与记忆");
          await record.tap();
          const popover = await page
            .locator(".group-record-popover")
            .boundingBox();
          check(
            popover.x >= 0 && popover.x + popover.width <= width,
            "group menu clipped",
          );
          await record.tap();
        }
        await tap("返回聊天列表");
        await page.waitForURL(base + "chat");
        results.push([width, info]);
      }
    }
    await page.goto(base + "chat/direct/33333333-3333-4333-8333-333333333333");
    const editor = page.locator(".group-rich-editor");
    await editor.fill("核对这条草稿。".repeat(80));
    for (const height of [475, 380, 800]) {
      await page.setViewportSize({ width: 360, height });
      await page.waitForFunction(
        (h) =>
          document.documentElement.style.getPropertyValue("--app-height") ===
          h + "px",
        height,
      );
      const inView = await page
        .locator(".direct-composer-footer button")
        .evaluate((node) => {
          const box = node.getBoundingClientRect();
          return (
            box.bottom <= innerHeight &&
            box.right <= innerWidth &&
            node.contains(
              document.elementFromPoint(box.x + box.width / 2, box.bottom - 2),
            )
          );
        });
      check(inView, "long draft clipped send at " + height);
      check(
        await editor.evaluate((e) => document.activeElement === e),
        "lost focus",
      );
    }
    await editor.fill("");
    check(!errors.length, errors.join("\n"));
    return results;
  } finally {
    await context.close();
  }
}
