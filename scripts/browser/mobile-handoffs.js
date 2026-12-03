async (page) => {
  const base = "http://127.0.0.1:4484";
  const group = "/app/groups/44444444-4444-4444-8444-444444444444";
  const workspace = "11111111-1111-4111-8111-111111111111";
  const check = (value, message) => {
    if (!value) throw Error(message);
  };
  const results = [];
  const state = async () =>
    (await page.request.get(base + "/__qa/handoff")).json();
  const setup = async (mode) => {
    await page.request.get(`${base}/__qa/handoff?mode=${mode}`);
    await page.goto(
      base + "/#/chat/groups/44444444-4444-4444-8444-444444444444",
    );
    await page.reload();
    await page.locator(".group-handoff-status").waitFor();
  };
  const status = page.locator(".group-handoff-status");
  for (const [width, height] of [
    [360, 800],
    [375, 812],
    [390, 844],
    [430, 932],
    [1280, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await setup("resumable");
    check(
      (await state()).calls.length === 0,
      "history must not invoke automatically",
    );
    const resume = status.getByRole("button", {
      name: "继续执行这条转交",
      exact: true,
    });
    await resume.scrollIntoViewIfNeeded();
    const bounds = await resume.boundingBox();
    check(
      bounds.x >= 0 && bounds.x + bounds.width <= width,
      "resume in viewport",
    );
    if (width <= 760) check(bounds.height >= 44, "touch target at least 44px");
    check(
      (await status.innerText()).includes("群外成员 · 未转交：不是本群成员"),
      "blocked reason visible",
    );
    await resume.click();
    await status.getByText("转交 hermes-researcher · 正在回复").waitFor();
    let calls = (await state()).calls;
    check(
      calls.length === 1 &&
        calls[0].path === group + "/messages/g1/handoffs" &&
        calls[0].workspace === workspace,
      "resume path and workspace",
    );
    if ([375, 390, 1280].includes(width))
      await page.screenshot({
        path: `output/mobile-sid767/handoff-running-${width}.png`,
      });
    await page.reload();
    await status.getByText("转交 hermes-researcher · 正在回复").waitFor();
    check((await state()).calls.length === 1, "refresh must not repeat resume");
    await status.getByRole("button", { name: "停止", exact: true }).click();
    await status.getByText("转交 hermes-researcher · 已停止").waitFor();
    calls = (await state()).calls;
    check(
      calls.length === 2 &&
        calls[1].path === group + "/turns/handoff-fixture/cancel" &&
        calls[1].workspace === workspace,
      "stop path and workspace",
    );
    await setup("failed");
    check(
      (await status.innerText()).includes("成员调用权限不足"),
      "target error visible",
    );
    const retry = status.getByRole("button", { name: "重试", exact: true });
    if (width <= 760)
      check((await retry.boundingBox()).height >= 44, "retry touch target");
    if (width === 375)
      await page.screenshot({
        path: "output/mobile-sid767/handoff-failed-375.png",
      });
    await retry.click();
    await status.getByText("转交 hermes-researcher · 正在回复").waitFor();
    calls = (await state()).calls;
    check(
      calls.length === 1 &&
        calls[0].path === group + "/turns/handoff-fixture/retry" &&
        calls[0].workspace === workspace,
      "retry path and workspace",
    );
    check(
      !(await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      )),
      "no horizontal overflow",
    );
    results.push({
      width,
      height,
      explicitResume: true,
      noAutomaticReplay: true,
      refresh: true,
      stop: true,
      retry: true,
      blockedReason: true,
      workspaceScope: true,
    });
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await setup("denied");
  await status
    .getByRole("button", { name: "继续执行这条转交", exact: true })
    .click();
  await page.getByRole("alert").filter({ hasText: "隔离验证：无权恢复转交" }).waitFor();
  check(
    (await state()).calls.length === 1,
    "permission error must not retry automatically",
  );
  await page.screenshot({
    path: "output/mobile-sid767/handoff-denied-375.png",
  });
  await setup("completed");
  await status.getByText("转交 hermes-researcher · 已回复").waitFor();
  check(
    (await status.getByRole("button").count()) === 0,
    "completed handoff has no resume/stop/retry",
  );
  await page.screenshot({
    path: "output/mobile-sid767/handoff-completed-375.png",
  });
  await page.request.get(base + "/__qa/handoff?mode=none");
  return {
    sizes: results,
    permissionDenied: true,
    completed: true,
    data: "isolated contract fixtures; no real Agent execution",
  };
}
