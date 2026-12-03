// Author self-check against the isolated mobile-fixture-server --compact-issues.
// No production writes and no real Agent execution.
export async function verifyIssueExecution({ page, output }) {
  const checks = [];
  const control = async (query) => page.fetch("/__qa/issue-cards?" + query);
  const rows = () =>
    page.evaluate(() =>
      [...document.querySelectorAll(".compact-issue-card")].map((c) => ({
        text: c.textContent,
        state: c.querySelector(".compact-issue-state")?.textContent,
        working: c.classList.contains("is-working"),
        edge: !!c.querySelector(".tool-border-beam"),
        worker: !!c.querySelector(".compact-issue-agent.is-working"),
        agent: c.querySelector(".compact-issue-agent")?.title,
        error: c.parentElement.querySelector(".compact-issue-error")
          ?.textContent,
      })),
    );
  const check = (ok, label) => {
    if (!ok) throw Error(label);
    checks.push(label);
    console.log("PASS", label);
  };
  const expectIdle = async () =>
    page.waitForFunction(
      () => {
        const cards = [...document.querySelectorAll(".compact-issue-card")];
        return (
          cards.length === 3 &&
          cards.every(
            (c) =>
              !c.classList.contains("is-working") &&
              !c.querySelector(
                ".tool-border-beam, .compact-issue-agent.is-working",
              ),
          )
        );
      },
      undefined,
      { timeout: 12000 },
    );
  const expectRunning = async () =>
    page.waitForFunction(
      () => {
        const cards = document.querySelectorAll(".compact-issue-card");
        return (
          cards.length === 3 &&
          cards[0].classList.contains("is-working") &&
          cards[1].classList.contains("is-working")
        );
      },
      undefined,
      { timeout: 12000 },
    );
  await control(
    "mode=compact&status=200&taskStatus=200&state=in_progress&running=0",
  );
  await page.goto(
    "http://127.0.0.1:4484/#/chat/groups/44444444-4444-4444-8444-444444444444",
  );
  await page.reload();
  await page.waitForSelector(".compact-issue-list");
  const point = await page.evaluate(() => {
    const r = document.querySelector(".messages").getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.move(point.x, point.y);
  await page.mouse.wheel(0, -600);
  await page.evaluate(() =>
    document
      .querySelector(".compact-issue-reference")
      .scrollIntoView({ block: "center" }),
  );
  await expectIdle();
  const idle = await rows();
  check(
    idle[0].state === "进行中" &&
      idle[1].state === "进行中" &&
      idle[0].agent === "Mika",
    "in-progress Issues with ended tasks retain status and assignee without either animation",
  );
  check(
    idle[2].state === "待办" && !idle[2].working,
    "queued Agent work has no card or avatar animation",
  );

  await control("running=1");
  await expectRunning();
  const running = await rows();
  check(
    running[0].worker &&
      running[0].edge &&
      running[0].agent === "hermes-researcher" &&
      !running[2].edge,
    "only actual executing task owners light the card and avatar",
  );
  const moving = await page.evaluate(async () => {
    const edge = document.querySelector(".tool-border-beam > i");
    const before = getComputedStyle(edge).transform;
    for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame);
    return getComputedStyle(edge).transform !== before;
  });
  check(moving, "running Issue border animation advances over browser frames");

  await control("running=0");
  await expectIdle();
  check(
    (await rows())[0].state === "进行中",
    "execution ending stops effects while Issue stays in progress",
  );
  await control("running=1&taskStatus=503");
  await page.waitForFunction(
    () => !!document.querySelector(".compact-issue-error"),
    undefined,
    { timeout: 12000 },
  );
  await expectIdle();
  check(
    (await rows())[0].state === "进行中",
    "task read failure never uses workflow status as running evidence",
  );
  await control("taskStatus=200&running=1");
  await expectRunning();
  check(
    (await rows())[0].worker,
    "fresh execution evidence restores animation after recovery",
  );
  await control("taskStatus=403");
  await expectIdle();
  check(
    (await rows())[0].agent === "Mika",
    "task permission loss removes worker animation and retains the Issue assignee",
  );
  await control("taskStatus=200&state=done&running=1");
  await page.waitForFunction(
    () =>
      document.querySelector(".compact-issue-state")?.textContent === "已完成",
    undefined,
    { timeout: 12000 },
  );
  const done = await rows();
  check(
    !done[0].working && !done[0].edge && !done[0].worker,
    "completed Issue stays still even if an old task still reports running",
  );
  const result = {
    checks,
    idle,
    running,
    done,
    independentQA: false,
    method:
      "author browser self-check with isolated API contracts; no production writes",
  };
  await (
    await import("node:fs/promises")
  ).writeFile(output, JSON.stringify(result, null, 2) + "\n");
  return result;
}
