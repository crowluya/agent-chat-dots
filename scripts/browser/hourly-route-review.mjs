import assert from "node:assert/strict";
export async function reviewHourlyRoute(page) {
  await page.goto("http://127.0.0.1:4485/#/statistics/usage");
  await page.reload();
  await page.fetch("/__qa/hourly?status=404");
  const checks = [];
  const check = (name, ok) => {
    assert.ok(ok, name);
    checks.push(name);
    console.log("PASS", name);
  };
  const missing = "Hourly statistics are unavailable for this date range";
  const select = "select[aria-label='Statistics time range']";
  for (const value of ["1", "yesterday"]) {
    await page.selectOption(select, value);
    await page.waitForFunction(
      (message) =>
        document
          .querySelector(".statistics-page [role=status]")
          ?.textContent.includes(message),
      missing,
    );
    check(
      `${value}: plain native 404 shows capability notice instead of response-format error`,
      await page.evaluate(() => {
        const s = document.querySelector(".statistics-page");
        return (
          s.textContent.includes(
            "Hourly statistics are unavailable for this date range",
          ) &&
          !s.textContent.includes("响应格式异常") &&
          !s.textContent.includes("Multica 请求失败") &&
          document.querySelectorAll(".native-token-bar").length === 1 &&
          ![...document.querySelectorAll("button")].some((b) =>
            b.textContent.includes("Export hourly CSV"),
          )
        );
      }),
    );
  }
  const reads = JSON.parse(
    (await page.fetch("/__qa/chat-navigation")).body,
  ).reads.filter((r) => {
    const url = new URL(r.path, "http://fixture");
    return (
      url.pathname === "/api/dashboard/usage/hourly" &&
      !url.searchParams.has("end")
    );
  });
  check(
    "today and yesterday use distinct selected-day requests",
    new Set(
      reads.map((r) =>
        new URL(r.path, "http://fixture").searchParams.get("date"),
      ),
    ).size === 2,
  );
  const normalized = await page.fetch(reads.at(-1).path, {
    headers: { "X-Workspace-ID": "11111111-1111-4111-8111-111111111111" },
  });
  check(
    "real application gateway preserves text 404 as JSON 404",
    normalized.status === 404 &&
      JSON.parse(normalized.body).error.includes("HTTP 404"),
  );
  await page.fetch("/__qa/hourly?status=200");
  await page.click("loc=role:button[name='Refresh usage']");
  await page.waitForFunction(
    () => document.querySelectorAll(".native-token-bar").length === 24,
  );
  check(
    "a supported yesterday endpoint still renders 24 exact hourly bins",
    await page.evaluate(() =>
      document
        .querySelectorAll(".native-token-bar")[14]
        .title.includes("4,250,000"),
    ),
  );
  await page.selectOption(select, "1");
  await page.waitForFunction(
    () => document.querySelectorAll(".native-token-bar").length === 24,
  );
  check(
    "a supported today endpoint keeps selected-day labels",
    await page.evaluate(() => {
      const date = new Intl.DateTimeFormat("en-CA", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date());
      return document.querySelector(".native-token-bar").title.startsWith(date);
    }),
  );
  await page.fetch("/__qa/hourly?status=500");
  await page.click("loc=role:button[name='Refresh usage']");
  await page.waitForFunction(() =>
    document
      .querySelector(".statistics-page")
      ?.textContent.includes("Hourly fixture error 500"),
  );
  check(
    "real server failures remain errors rather than unsupported capability or zero usage",
    await page.evaluate(
      () =>
        !document.querySelector(".native-token-bar") &&
        !document
          .querySelector(".statistics-page")
          .textContent.includes(
            "Hourly statistics are unavailable for this date range",
          ) &&
        [...document.querySelectorAll("button")].find((b) =>
          b.textContent.includes("Export hourly CSV"),
        ).disabled,
    ),
  );
  await page.fetch("/__qa/hourly?status=404");
  await page.click("loc=role:button[name='Refresh usage']");
  await page.waitForFunction(
    (message) =>
      document
        .querySelector(".statistics-page [role=status]")
        ?.textContent.includes(message),
    missing,
  );
  await page.selectOption(select, "7");
  await page.click("loc=role:button[name='By hour']");
  await page.waitForFunction(
    () => document.querySelectorAll(".native-token-bar").length === 24,
  );
  check(
    "switching to a supported date range loads workspace hour totals",
    await page.evaluate(() =>
      document
        .querySelector(".statistics-page")
        .textContent.includes("grouped by hour of day"),
    ),
  );
  return {
    checks,
    actualGateway: true,
    syntheticNative: true,
    independentQA: false,
  };
}
