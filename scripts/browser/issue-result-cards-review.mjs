// ego-browser, against mobile-fixture-server.mjs --compact-issues only.
// Synthetic API contracts; never creates an Issue or starts an Agent.
export async function verifyIssueResultCards({ page, output }) {
  const checks = [];
  const check = (value, name) => {
    if (!value) throw Error(name);
    checks.push(name);
    console.log("PASS", name);
  };
  const group =
    "http://127.0.0.1:4484/#/chat/groups/44444444-4444-4444-8444-444444444444";
  const card = ".compact-issue-card",
    list = ".compact-issue-list";
  const control = async (query) =>
    JSON.parse((await page.fetch("/__qa/issue-cards?" + query)).body);
  const count = () =>
    page.evaluate(
      () => document.querySelectorAll(".compact-issue-card").length,
    );
  const scroll = () =>
    page.evaluate(() =>
      document
        .querySelector(".compact-issue-list")
        ?.scrollIntoView({ block: "center" }),
    );
  const row = (i) =>
    page.evaluate((index) => {
      const c = document.querySelectorAll(".compact-issue-card")[index];
      return (
        c && {
          working: c.classList.contains("is-working"),
          blocked: c.classList.contains("is-blocked"),
          text: c.textContent,
          avatar: c.querySelector(".compact-issue-agent")?.title,
          agentWorking: !!c.querySelector(".compact-issue-agent.is-working"),
          edge: !!c.querySelector(".tool-border-beam"),
          background: getComputedStyle(c).backgroundColor,
          animation:
            c.querySelector(".compact-issue-agent") &&
            getComputedStyle(c.querySelector(".compact-issue-agent"), "::after")
              .animationName,
        }
      );
    }, i);
  const initialReads = (
    await control(
      "mode=compact&status=200&running=1&taskStatus=200&state=blocked",
    )
  ).reads.length;
  await page.goto(group);
  await page.reload();
  await page.waitForSelector(list);
  await scroll();
  await page.waitForFunction(
    () => document.querySelectorAll(".compact-issue-card").length === 3,
  );
  await page.waitForFunction(
    () => !!document.querySelector(".compact-issue-agent.is-working"),
  );
  check(
    (await page.evaluate(
      () => document.querySelector(".compact-issue-list").open,
    )) && (await count()) === 3,
    "group opens by default with exactly three short cards",
  );
  check(
    (await control("")).reads
      .slice(initialReads)
      .every((p) => !/FIXTURE-4[5-8]|00000000004[5-8]/.test(p)),
    "hidden batches do not fetch Issue metadata or tasks",
  );
  const first = await row(0),
    second = await row(1),
    third = await row(2);
  check(
    first.blocked &&
      first.background === "rgb(255, 242, 242)" &&
      first.text.includes("阻塞"),
    "blocked Issue is red and has a text status",
  );
  check(
    first.agentWorking && first.avatar === "hermes-researcher",
    "actual task owner appears at the far right instead of the different assignee",
  );
  check(
    first.working &&
      first.edge &&
      second.working &&
      !third.working &&
      !third.agentWorking,
    "only Issue execution or in-progress status lights the card; queued task does not light the avatar",
  );
  await page.hover(".compact-issue-reference >> nth=0");
  await page.hover(".compact-issue-card .compact-issue-agent >> nth=0");
  check(
    await page.evaluate(() => {
      const t = document.querySelector(
        ".compact-issue-agent .compact-agent-tooltip",
      );
      return (
        getComputedStyle(t).display === "block" &&
        t.textContent === "hermes-researcher"
      );
    }),
    "hovering the small Agent avatar shows its name",
  );
  const moves = await page.evaluate(async () => {
    const a = document.querySelector(".compact-issue-agent.is-working"),
      edge = document.querySelector(
        ".compact-issue-card .tool-border-beam > i",
      );
    const before = [
      getComputedStyle(a, "::after").getPropertyValue("--activity-angle"),
      getComputedStyle(edge).transform,
    ];
    for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
    return (
      before[0] !==
        getComputedStyle(a, "::after").getPropertyValue("--activity-angle") &&
      before[1] !== getComputedStyle(edge).transform
    );
  });
  check(
    moves,
    "both avatar ring and Issue rim visibly advance over animation frames",
  );
  await page.cdp("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  check(
    await page.evaluate(
      () =>
        getComputedStyle(
          document.querySelector(".compact-issue-agent.is-working"),
          "::after",
        ).animationName === "none" &&
        getComputedStyle(
          document.querySelector(".compact-issue-card .tool-border-beam"),
        ).animationName === "none",
    ),
    "reduced-motion preference stops both animations",
  );
  await page.cdp("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
  });
  await page.click(".compact-issues-more");
  await page.waitForFunction(
    () => document.querySelectorAll(".compact-issue-card").length === 6,
  );
  check(
    (await count()) === 6,
    "first More click appends the next three Issues",
  );
  await page.click(".compact-issues-more");
  await page.waitForFunction(
    () => document.querySelectorAll(".compact-issue-card").length === 7,
  );
  check(
    (await count()) === 7 &&
      (await page.evaluate(
        () => !document.querySelector(".compact-issues-more"),
      )),
    "last click appends the remainder and removes More",
  );
  check(
    await page.evaluate(() => {
      const rows = [...document.querySelectorAll(".compact-issue-card")];
      return rows.every(
        (e, i) =>
          !i ||
          e.getBoundingClientRect().top >=
            rows[i - 1].getBoundingClientRect().bottom,
      );
    }),
    "new cards appear below existing cards in original order",
  );
  check(
    !(await row(6)).avatar,
    "human assignees do not get a fabricated Agent avatar",
  );
  await page.click(".compact-issue-card >> nth=0");
  await page.waitForSelector("dialog[open]");
  await page.waitForFunction(() =>
    document
      .querySelector("dialog[open]")
      ?.textContent.includes("检查报告已提交，等待审核。"),
  );
  check(
    await page.evaluate(() =>
      document
        .querySelector("dialog[open]")
        .textContent.includes("修复阻塞的登录问题"),
    ),
    "clicking any card opens canonical Issue details and discussion",
  );
  await page.press("dialog", "Escape");
  await control("taskStatus=403");
  await page.waitForFunction(
    () =>
      !!document.querySelector(".compact-issue-error") &&
      !document.querySelector(".compact-issue-agent.is-working"),
    undefined,
    { timeout: 12000 },
  );
  check(
    !(await row(0)).agentWorking && (await row(0)).avatar === "Mika",
    "task permission loss removes cached worker and animation, retaining only authorized assignee",
  );
  await control("taskStatus=200&running=1&state=done");
  await page.waitForFunction(
    () =>
      document.querySelector(".compact-issue-card .compact-issue-state")
        ?.textContent === "已完成",
    undefined,
    { timeout: 12000 },
  );
  check(
    !(await row(0)).working && !(await row(0)).agentWorking,
    "completed Issue stops both effects even if an old task still says running",
  );
  await control("status=503");
  await page.waitForFunction(
    () =>
      !!document.querySelector(".compact-issue-error") &&
      !document.querySelector(".compact-issue-card.is-working"),
    undefined,
    { timeout: 12000 },
  );
  check(
    (await count()) === 7 &&
      (await page.evaluate(() =>
        document
          .querySelector(".compact-issue-error")
          .textContent.includes("上次读取"),
      )),
    "transient Issue read failures retain labeled stale cards and stop misleading effects",
  );
  await control("status=403");
  await page.waitForFunction(
    () =>
      !!document.querySelector(".compact-issue-reference .reference-error") &&
      !document.querySelector(".compact-issue-card"),
    undefined,
    { timeout: 12000 },
  );
  check(
    (await count()) === 0 &&
      (await page.evaluate(
        () =>
          !document
            .querySelector(".compact-issue-list")
            .textContent.includes("修复阻塞的登录问题"),
      )),
    "Issue access revocation removes cached title, avatars and card",
  );
  await control("status=200&taskStatus=200&running=1&state=blocked");
  await page.evaluate(() =>
    document
      .querySelector(".compact-issue-reference .reference-error button")
      .click(),
  );
  await page.waitForSelector(card);
  check((await count()) >= 1, "explicit retry recovers an authorized Issue");
  const layouts = [];
  for (const width of [360, 375, 760, 1280]) {
    await page.cdp("Emulation.setDeviceMetricsOverride", {
      width,
      height: 900,
      deviceScaleFactor: 1,
      mobile: width <= 760,
    });
    await page.reload();
    await page.waitForSelector(list);
    await scroll();
    await page.waitForFunction(
      () => document.querySelectorAll(".compact-issue-card").length === 3,
    );
    const layout = await page.evaluate(() => ({
      width: innerWidth,
      rows: [...document.querySelectorAll(".compact-issue-card")].map((e) => {
        const r = e.getBoundingClientRect(),
          t = e.querySelector(".compact-issue-title"),
          a = e.querySelector(".compact-issue-agents");
        return {
          left: r.left,
          right: r.right,
          height: r.height,
          overflow: e.scrollWidth - e.clientWidth,
          singleLine: getComputedStyle(t).whiteSpace === "nowrap",
          agentRight:
            !a ||
            a.getBoundingClientRect().right >= t.getBoundingClientRect().right,
        };
      }),
    }));
    check(
      layout.rows.every(
        (r) =>
          r.left >= 0 &&
          r.right <= width + 1 &&
          r.height === 44 &&
          r.overflow <= 1 &&
          r.singleLine &&
          r.agentRight,
      ),
      `single-line cards and right avatars fit ${width}px`,
    );
    layouts.push(layout);
  }
  await page.click(".compact-issue-list > summary");
  await page.waitForFunction(
    () => !document.querySelector(".compact-issue-reference"),
  );
  check(
    (await count()) === 0,
    "explicitly collapsing the group list unmounts cards",
  );
  await page.click(".compact-issue-list > summary");
  await page.waitForSelector(card);
  check(
    (await count()) <= 3,
    "reopening the group preserves the visible batch",
  );
  await control("mode=saved&status=200");
  await page.fetch("/__qa/state?phase=3");
  await page.goto(
    "http://127.0.0.1:4484/#/chat/direct/33333333-3333-4333-8333-333333333333",
  );
  await page.reload();
  await page.waitForSelector(".direct-chat-room .related-issues");
  check(
    await page.evaluate(
      () =>
        !document.querySelector(".direct-chat-room .related-issues").open &&
        !document.querySelector(".direct-chat-room .native-issue-reference"),
    ),
    "private chat keeps its existing collapsed lazy references",
  );
  await page.click(".direct-chat-room .related-issues > summary");
  await page.waitForSelector(".multica-issue-card");
  check(
    await page.evaluate(
      () => !!document.querySelector(".multica-issue-card h4"),
    ),
    "private expanded details retain the existing full card",
  );
  await control("mode=stream&status=200");
  await page.fetch("/__qa/state?phase=0");
  await page.goto(group);
  await page.reload();
  await page.waitForSelector(".native-chat-reply");
  check(
    await page.evaluate(() => !document.querySelector(".compact-issue-list")),
    "raw tool outputs do not generate Issue cards",
  );
  await page.fetch("/__qa/state?phase=2");
  await page.waitForSelector(".compact-issue-list");
  await scroll();
  await page.waitForSelector(card);
  check(
    (await count()) === 1,
    "fragmented live reply resolves one Issue card without duplication",
  );
  const result = {
    checks,
    layouts,
    independentQA: false,
    method:
      "author self-check with isolated API fixtures; no real task execution",
  };
  await (
    await import("node:fs/promises")
  ).writeFile(output, JSON.stringify(result, null, 2) + "\n");
  return result;
}
