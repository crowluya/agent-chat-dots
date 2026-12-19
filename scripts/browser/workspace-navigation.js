// Built app with chat-navigation-fixture.mjs --usage-hourly.
// playwright-cli run-code --filename=scripts/browser/workspace-navigation.js
async (browserPage) => {
  const base = "http://127.0.0.1:4485/#/";
  const browser = browserPage.context().browser();
  const checks = [];
  for (const width of [360, 390, 430, 1440]) {
    const mobile = width < 760;
    const context = await browser.newContext({
      viewport: { width, height: mobile ? 844 : 900 },
      hasTouch: mobile,
      isMobile: mobile,
      locale: "zh-CN",
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(5000);
    const checkAvatars = async (selector) => {
      const avatars = page.locator(selector);
      await avatars.first().waitFor();
      const round = await avatars.evaluateAll((nodes) =>
        nodes.every((node) => {
          const { width, height } = node.getBoundingClientRect();
          return (
            width === height && getComputedStyle(node).borderRadius === "50%"
          );
        }),
      );
      if (!round) throw Error(`Non-circular avatar at ${width}: ${selector}`);
    };
    try {
      if (mobile) {
        await page.route("**/app/orca/access*", (r) =>
          r.fulfill({ json: { available: true } }),
        );
        await page.route("**/app/orca/catalog*", (r) =>
          r.fulfill({
            json: {
              version: "1",
              agents: ["codex"],
              worktrees: [],
              conversations: [],
              bots: [
                { name: "Review Bot", agent: "codex", id: "a".repeat(32) },
              ],
              groupCreation: true,
            },
          }),
        );
        await page.goto(base + "chat?new=group");
        await page
          .locator(".group-settings-body > p")
          .filter({ hasText: "Orca Bot" })
          .waitFor();
        await page.locator(".group-mobile-member-entry").tap();
        const choice = page
          .locator(".group-agent-choice")
          .filter({ hasText: "Review Bot" });
        await checkAvatars(".group-agent-choice .avatar");
        await choice.tap();
        if (!(await choice.locator("input").isChecked()))
          throw Error("Bot selection failed at " + width);
        await page.locator(".group-member-mobile-done button").tap();
        await page.locator(".group-mobile-member-entry").waitFor();
        if (!(await choice.locator("input").isChecked()))
          throw Error("Selection lost after returning");
        checks.push([width, "group"]);
        let previews = 0;
        await page.route("**/app/runtime-files/query*", (r) => {
          const { action } = r.request().postDataJSON();
          if (action === "roots")
            return r.fulfill({
              json: {
                machine: "Studio",
                configured: true,
                runtime_id: "runtime-fixture",
                binding_version: "1",
                roots: [{ id: "docs", label: "Docs" }],
              },
            });
          const file = {
            name: "README.md",
            path: "README.md",
            kind: "file",
            size: 10,
          };
          if (action === "list")
            return r.fulfill({
              json: { entries: [file], version: "1", next_offset: null },
            });
          if (action !== "preview") return r.abort();
          previews++;
          return previews === 1
            ? r.fulfill({ status: 503, json: { error: "Unavailable" } })
            : r.fulfill({
                json: {
                  ...file,
                  kind: "markdown",
                  text: "# Restored",
                  version: "1",
                },
              });
        });
        await page.goto(base + "files");
        await page.locator(".runtime-files-entry").tap();
        await page.getByRole("button", { name: "重试预览" }).tap();
        await page.getByRole("heading", { name: "Restored" }).waitFor();
        await page.locator(".runtime-files-back").tap();
        await page.waitForFunction(() =>
          document.activeElement?.matches(
            '.runtime-files-entry[aria-current="true"]',
          ),
        );
        if (previews !== 2) throw Error("Unexpected preview requests");
        checks.push([width, "file"]);
      }
      await page.goto(base + "chat");
      await checkAvatars(
        '.conversation[data-conversation-kind="group"] .avatar',
      );
      await checkAvatars(".unified-conversations .avatar:visible");
      await page.goto(
        base + "chat/direct/33333333-3333-4333-8333-333333333333",
      );
      await checkAvatars(".direct-chat-room .message.mine > .avatar");
      await page.goto(
        base + "chat/groups/44444444-4444-4444-8444-444444444444",
      );
      await checkAvatars(".issue-group-room .message.mine > .avatar");
      if (!mobile)
        await checkAvatars(".issue-group-room .chat-header > .avatar");
      if (!(await page.locator(".drawer-member").first().isVisible()))
        await page.getByRole("button", { name: "群信息", exact: true }).click();
      await checkAvatars(".drawer-member .avatar");
      await page.getByRole("button", { name: "关闭信息抽屉" }).click();
      checks.push([width, "chat avatars"]);
      await page.goto(base + "statistics/usage");
      await page.getByLabel("统计时间范围").selectOption("7");
      await page.getByRole("button", { name: "按小时", exact: true }).click();
      await page.waitForFunction(
        () => document.querySelectorAll(".native-token-bar").length === 24,
      );
      const select = (loc) => (mobile ? loc.tap() : loc.click());
      await select(page.locator(".native-token-bar").nth(2));
      await select(page.locator(".usage-peak"));
      await page.waitForFunction(() => {
        const bars = [...document.querySelectorAll(".native-token-bar")];
        const heights = bars.map(
          (b) => b.querySelector("span").getBoundingClientRect().height,
        );
        return (
          document.activeElement ===
            bars[heights.indexOf(Math.max(...heights))] &&
          document.activeElement.dataset.selected === "true"
        );
      });
      checks.push([width, "peak"]);
      if (errors.length) throw Error(errors.join("\n"));
    } finally {
      await context.close();
    }
  }
  return checks;
}
