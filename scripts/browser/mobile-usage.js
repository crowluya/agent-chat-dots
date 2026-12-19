// With chat-navigation-fixture.mjs --usage-hourly and a built frontend:
// playwright-cli run-code --filename=scripts/browser/mobile-usage.js
async (browserPage) => {
  const context = await browserPage.context().browser().newContext({
    hasTouch: true,
    isMobile: true,
    locale: "zh-CN",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const base = "http://127.0.0.1:4485/#/";
  const button = (name) => page.getByRole("button", { name });
  const back = async () => {
    await page.locator(".mobile-page-header button").tap();
    await page.waitForURL(base + "me");
  };
  const openUsage = async () => {
    await button(/^用量分析/).tap();
    await page.waitForURL(base + "statistics/usage");
    await page.locator(".native-token-bar").first().waitFor();
  };
  const unit = page.getByLabel("Token 数值单位");
  const period = page.getByLabel("统计时间范围");
  const search = page.getByLabel("搜索智能体…");
  const checked = [];
  try {
    for (const width of [360, 390, 430]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(base + "me");
      await page.reload();
      await openUsage();
      await unit.selectOption("exact");
      await period.selectOption("7");
      await button("按小时").tap();
      await page.waitForFunction(
        () => document.querySelectorAll(".native-token-bar").length === 24,
      );
      await search.fill("Mira");
      await back();
      for (const entry of [/^额度信息/, /^Coding Plan/]) {
        await button(entry).tap();
        await page.waitForURL(base + "statistics/quota");
        await page.locator(".quota-provider").first().waitFor();
        await back();
      }
      await openUsage();
      if (
        (await unit.inputValue()) !== "exact" ||
        (await period.inputValue()) !== "7" ||
        (await search.inputValue()) !== "Mira" ||
        (await button("按小时").getAttribute("aria-pressed")) !== "true" ||
        (await page.locator(".native-token-bar").count()) !== 24
      )
        throw Error("Usage filters lost on return at " + width);
      await button("按日").tap();
      await page.waitForFunction(
        () => document.querySelectorAll(".native-token-bar").length === 7,
      );
      await back();
      checked.push(width);
    }
    return checked;
  } finally {
    await context.close();
  }
}
