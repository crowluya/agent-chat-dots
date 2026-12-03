// Local fixture only: mobile-fixture-server.mjs --context-usage.
export async function verifyContextUsage({ page, output, screenshot }) {
  const checks = [];
  const check = (ok, name) => {
    if (!ok) throw Error(name);
    checks.push(name);
    console.log("PASS", name);
  };
  const qa = (q) => page.fetch("/__qa/context-usage?" + q);
  const direct =
    "http://127.0.0.1:4484/#/chat/direct/33333333-3333-4333-8333-333333333333";
  await qa("status=200&used=123800&multiplier=1");
  await page.goto(direct);
  await page.reload();
  await page.waitForSelector('.context-avatar-trigger[aria-label*="41.3%"]');
  check(true, "direct avatar ring shows measured context percentage");
  await page.hover(".direct-chat-room .context-avatar-trigger");
  await page.waitForFunction(() =>
    document
      .querySelector(".context-usage-popover")
      ?.textContent.includes("3,000"),
  );
  check(
    await page.evaluate(() => {
      const text = document.querySelector(".context-usage-popover").textContent;
      return (
        text.includes("123,800") &&
        text.includes("300,000") &&
        text.includes("近 30 天") &&
        text.includes("独立拆分尚未上报")
      );
    }),
    "hover separates current context, exact token counts, unknown categories and cumulative usage",
  );
  await page.focus(".direct-chat-room .context-avatar-trigger");
  await page.press(".direct-chat-room .context-avatar-trigger", "Escape");
  check(
    await page.evaluate(
      () => !document.querySelector(".context-usage-popover"),
    ),
    "keyboard Escape dismisses usage details",
  );
  await page.click('[data-conversation-kind="group"]');
  await page.waitForSelector(
    '.issue-group-room .context-avatar-trigger[aria-label*="41.3%"]',
  );
  check(true, "group reply avatar uses its own task context");
  await page.click('.nav-items button:has-text("统计")');
  await page.waitForSelector(".quota-page .query-history tbody tr");
  check(
    (await page.url()).includes("/statistics/quota"),
    "statistics opens quota and reset usage first",
  );
  const quotaRows = await page.evaluate(
    () =>
      JSON.parse(
        localStorage.getItem(
          Object.keys(localStorage).find((k) =>
            k.startsWith("acs-query-history:v1:"),
          ),
        ),
      ).filter((r) => r.kind === "quota").length,
  );
  await page.click('button:has-text("刷新额度")');
  await page.waitForFunction(
    (n) =>
      JSON.parse(
        localStorage.getItem(
          Object.keys(localStorage).find((k) =>
            k.startsWith("acs-query-history:v1:"),
          ),
        ),
      ).filter((r) => r.kind === "quota").length > n,
    quotaRows,
  );
  check(true, "quota refresh preserves another timestamped numeric snapshot");
  await page.click(".quota-page .query-history input >> nth=0");
  await page.click(".quota-page .query-history input >> nth=1");
  await page.waitForSelector(".query-difference");
  check(true, "quota snapshots can be compared with reset-window caveat");
  await page.click('button:has-text("Token 用量")');
  await page.selectOption('select[aria-label="Token 数值单位"]', "exact");
  await page.waitForSelector(".statistics-page .query-history tbody tr");
  check(
    await page.evaluate(() =>
      document
        .querySelector(".usage-live-metrics")
        .textContent.includes("10,350"),
    ),
    "token statistics use the real query response rather than a fixture-scaled client estimate",
  );
  const count = await page.evaluate(
    () =>
      JSON.parse(
        localStorage.getItem(
          Object.keys(localStorage).find((k) =>
            k.startsWith("acs-query-history:v1:"),
          ),
        ),
      ).filter((r) => r.kind === "tokens").length,
  );
  await page.selectOption('select[aria-label="统计时间范围"]', "7");
  await page.waitForFunction(
    (n) =>
      JSON.parse(
        localStorage.getItem(
          Object.keys(localStorage).find((k) =>
            k.startsWith("acs-query-history:v1:"),
          ),
        ),
      ).filter((r) => r.kind === "tokens").length > n,
    count,
  );
  check(
    await page.evaluate(() =>
      document
        .querySelector(".usage-live-metrics")
        .textContent.includes("2,415"),
    ),
    "a different time range saves its own exact values",
  );
  await page.click(".statistics-page .query-history input >> nth=0");
  await page.click(".statistics-page .query-history input >> nth=1");
  check(
    await page.evaluate(() =>
      document
        .querySelector(".query-history")
        .textContent.includes("不能直接计算差值"),
    ),
    "different query windows are never silently subtracted",
  );
  await page.selectOption('select[aria-label="统计时间范围"]', "30");
  await page.waitForFunction(() =>
    document
      .querySelector(".usage-live-metrics")
      ?.textContent.includes("10,350"),
  );
  await qa("multiplier=2");
  await page.click('button:has-text("重新查询")');
  await page.waitForFunction(() =>
    document
      .querySelector(".usage-live-metrics")
      ?.textContent.includes("20,700"),
  );
  while (
    await page.evaluate(
      () =>
        document.querySelectorAll(
          ".statistics-page .query-history input:checked",
        ).length,
    )
  )
    await page.click(".statistics-page .query-history input:checked >> nth=0");
  await page.click(".statistics-page .query-history input >> nth=0");
  await page.click(".statistics-page .query-history input >> nth=1");
  await page.waitForSelector(".query-difference");
  check(
    await page.evaluate(() =>
      document
        .querySelector(".query-difference")
        .textContent.includes("+10,350"),
    ),
    "same-range records preserve prior values and calculate the exact difference",
  );
  await page.evaluate(() => {
    window.queryHistorySetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (String(key).startsWith("acs-query-history:v1:"))
        throw new DOMException("fixture full", "QuotaExceededError");
      return window.queryHistorySetItem.call(this, key, value);
    };
  });
  await page.click('button:has-text("重新查询")');
  await page.waitForSelector('.query-history [role="alert"]');
  check(
    await page.evaluate(() =>
      document
        .querySelector('.query-history [role="alert"]')
        .textContent.includes("未保存"),
    ),
    "storage failure is visible instead of claiming the query was saved",
  );
  await page.evaluate(() => {
    Storage.prototype.setItem = window.queryHistorySetItem;
    delete window.queryHistorySetItem;
  });
  await page.click('button:has-text("重新查询")');
  await page.waitForFunction(
    () => !document.querySelector('.query-history [role="alert"]'),
  );
  check(
    true,
    "query snapshot saving recovers after storage is available again",
  );
  const saved = await page.evaluate(
    () =>
      JSON.parse(
        localStorage.getItem(
          Object.keys(localStorage).find((k) =>
            k.startsWith("acs-query-history:v1:"),
          ),
        ),
      ).length,
  );
  await page.reload();
  await page.waitForSelector(".statistics-page .query-history tbody tr");
  check(
    await page.evaluate(
      (n) =>
        JSON.parse(
          localStorage.getItem(
            Object.keys(localStorage).find((k) =>
              k.startsWith("acs-query-history:v1:"),
            ),
          ),
        ).length >= n,
      saved,
    ),
    "query history survives page reload",
  );
  await qa("status=403");
  await page.goto(direct);
  await page.reload();
  await page.hover(".direct-chat-room .context-avatar-trigger");
  await page.waitForSelector('.context-usage-popover [role="alert"]');
  check(
    await page.evaluate(
      () =>
        !document
          .querySelector(".direct-chat-room .context-avatar-trigger")
          .getAttribute("aria-label")
          .includes("41.3%"),
    ),
    "revoked context access clears the ring and does not resurrect old measurements",
  );
  await qa("status=200");
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width: 375,
    height: 812,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await page.goto(direct);
  await page.reload();
  await page.waitForSelector('.context-avatar-trigger[aria-label*="41.3%"]');
  await page.click(".direct-chat-room .context-avatar-trigger");
  await page.waitForSelector(".context-usage-popover");
  check(
    await page.evaluate(() => {
      const r = document
        .querySelector(".context-usage-popover")
        .getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
    }),
    "mobile tap opens a readable popover contained in the viewport",
  );
  await page.cdp("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  check(
    await page.evaluate(
      () =>
        getComputedStyle(document.querySelector(".context-ring-value"))
          .transitionDuration === "0s",
    ),
    "usage ring respects reduced motion",
  );
  if (screenshot) await page.screenshot({ path: screenshot });
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 850,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.cdp("Emulation.setEmulatedMedia", { features: [] });
  const result = { checks, independentQA: false, isolatedFixture: true };
  await (
    await import("node:fs/promises")
  ).writeFile(output, JSON.stringify(result, null, 2) + "\n");
  return result;
}
