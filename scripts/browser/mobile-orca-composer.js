// Run with chat-navigation-fixture.mjs --rich-composer --dist dist and a fresh Playwright page.
async (page) => {
  const base = "http://127.0.0.1:4485";
  const id = "44444444-4444-4444-8444-444444444444";
  const bot = {
    id: "a1111111-1111-4111-8111-111111111111",
    name: "Orca Review",
    agent: "codex",
    settingsKey: "f".repeat(32),
    defaults: { model: "gpt-5", effort: "high" },
  };
  const key = "orca:bot:" + bot.id;
  const groups = base + "/app/groups";
  await page.route(base + "/app/orca/access*", (r) =>
    r.fulfill({ json: { available: true } }),
  );
  await page.route(base + "/app/orca/catalog*", (r) =>
    r.fulfill({
      json: {
        agents: ["codex"],
        worktrees: [],
        conversations: [],
        bots: [bot],
      },
    }),
  );
  await page.route(base + "/app/orca/bots", (r) =>
    r.fulfill({
      json: { bots: [{ ...bot, key: bot.settingsKey, canManage: true }] },
    }),
  );
  await page.route(groups, async (r) => {
    const json = await (await r.fetch()).json();
    const group = json.find((g) => g.id === id);
    group.orca_members_enabled = true;
    group.members = [
      ...group.agent_ids.map((key) => ({
        source: "multica",
        native_id: key,
        key,
      })),
      { source: "orca", native_id: bot.id, key, name: bot.name },
    ];
    await r.fulfill({ json });
  });
  await page.route(groups + "/" + id + "/orca-goal*", (r) =>
    r.fulfill({ json: { supported: true } }),
  );
  await page.route(groups + "/" + id + "/conversation*", async (r) => {
    const json = await (await r.fetch()).json();
    const message = {
      id: "review",
      seq: 1,
      role: "assistant",
      speaker: bot.name,
      content: "请检查手机端引用和键盘布局。",
      member_source: "orca",
      agent_id: key,
      orca_bot_id: bot.id,
      created_at: new Date().toISOString(),
    };
    json.messages = new URL(r.request().url()).searchParams.has("after")
      ? []
      : [message];
    json.has_more = false;
    json.turns = [];
    await r.fulfill({ json });
  });
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto(base + "/#/chat/groups/" + id);
  await page.locator(".group-quote-action").last().click();
  const editor = page.locator(".issue-group-room .group-rich-editor");
  await page.locator(".bot-quote-model").waitFor();
  await page
    .getByRole("button", { name: "按目标推进工作", exact: true })
    .waitFor();
  const draft = "请核对一下这周的排期，确认没有问题后在群里通知大家。";
  await editor.fill(draft);
  for (const [width, height] of [
    [320, 333],
    [360, 406],
    [375, 280],
    [390, 844],
    [1280, 860],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(
      () =>
        document.documentElement.style.getPropertyValue("--app-height") ===
        innerHeight + "px",
    );
    const issues = await page
      .locator(".issue-group-room .composer-wrap")
      .evaluate((wrap) => {
        const problems = [];
        if (wrap.scrollWidth > wrap.clientWidth + 1) problems.push("overflow");
        const selectors =
          ".composer-tools > button, .composer-toolbar summary, .group-rich-editor, .composer-footer button";
        for (const el of wrap.querySelectorAll(selectors)) {
          const r = el.getBoundingClientRect();
          if (!r.width) continue;
          const center = document.elementFromPoint(
            r.x + r.width / 2,
            r.y + r.height / 2,
          );
          if (
            r.left < -1 ||
            r.right > innerWidth + 1 ||
            r.bottom > innerHeight + 1 ||
            r.top < -1 ||
            !el.contains(center)
          )
            problems.push(el.title || el.className);
        }
        return problems;
      });
    if (issues.length)
      throw Error(
        width + "x" + height + " clipped or covered " + issues.join(", "),
      );
    if (!(await editor.innerText()).includes(draft))
      throw Error("Draft lost on resize");
  }
};
