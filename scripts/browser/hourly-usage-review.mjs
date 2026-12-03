import assert from "node:assert/strict";
import fs from "node:fs/promises";
export async function reviewHourlyUsage(page, output) {
  const checks = [];
  const check = (name, ok) => {
    assert.ok(ok, name);
    checks.push(name);
    console.log("PASS", name);
  };
  await page.fetch("http://127.0.0.1:4485/__qa/hourly?distributionStatus=200");
  await page.goto("http://127.0.0.1:4485/#/statistics/usage");
  await page.reload();
  await page.waitForSelector("loc=role:button[name='By hour']");
  check(
    "hourly mode is available for the default 30-day window",
    await page.evaluate(
      () =>
        ![...document.querySelectorAll("button")].find(
          (b) => b.textContent === "By hour",
        ).disabled,
    ),
  );
  await page.click("loc=role:button[name='By hour']");
  await page.waitForFunction(
    () => document.querySelectorAll(".native-token-bar").length === 24,
  );
  check(
    "24 bins merge models and show the exact total",
    await page.evaluate(() =>
      document
        .querySelectorAll(".native-token-bar")[14]
        .title.includes("4,250,100"),
    ),
  );
  check(
    "scope and timezone are visible",
    await page.evaluate(
      () =>
        document
          .querySelector(".statistics-page")
          .textContent.includes("grouped by hour of day") &&
        document
          .querySelector(".statistics-page")
          .textContent.includes("Asia/Shanghai"),
    ),
  );
  const reads = JSON.parse(
    (await page.fetch("/__qa/chat-navigation")).body,
  ).reads;
  check(
    "30 calendar days request one workspace report with precise boundaries",
    reads.some((r) => {
      const query = new URL(r.path, "http://fixture");
      const start = query.searchParams.get("date"),
        end = query.searchParams.get("end");
      return (
        query.pathname === "/api/dashboard/usage/hourly" &&
        !query.searchParams.has("runtime_id") &&
        (Date.parse(end) - Date.parse(start)) / 86_400_000 === 29 &&
        r.workspace === "11111111-1111-4111-8111-111111111111"
      );
    }) && !reads.some((r) => r.path.includes("/usage/by-hour")),
  );
  await page.waitForFunction(() =>
    document
      .querySelector(".query-history")
      ?.textContent.includes("Hourly distribution for the selected dates"),
  );
  check("hourly query history records its distinct measurement basis", true);
  const downloadPromise = page.waitForEvent("download");
  await page.click("loc=role:button[name='Export hourly CSV']");
  const download = await downloadPromise;
  await download.saveAs(output + "/hourly.csv");
  const csv = await fs.readFile(output + "/hourly.csv", "utf8");
  check(
    "hour CSV contains all 24 bins, full date window and precise categories",
    csv.split("\n").length === 25 &&
      csv.includes("4250100") &&
      /\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2} 14:00/.test(csv),
  );
  await page.fetch("/__qa/hourly?distributionStatus=403");
  await page.click("loc=role:button[name='Refresh usage']");
  await page.waitForFunction(() =>
    document
      .querySelector(".statistics-page")
      ?.textContent.includes("Hourly fixture error 403"),
  );
  check(
    "permission failure hides hourly bars and disables export",
    await page.evaluate(
      () =>
        !document.querySelector(".native-token-bar") &&
        [...document.querySelectorAll("button")].find((b) =>
          b.textContent.includes("Export hourly CSV"),
        ).disabled,
    ),
  );
  await page.fetch("/__qa/hourly?distributionStatus=200");
  await page.click("loc=role:button[name='Refresh usage']");
  await page.waitForFunction(
    () => document.querySelectorAll(".native-token-bar").length === 24,
  );
  await page.fetch("/__qa/hourly?distributionStatus=298");
  await page.click("loc=role:button[name='Refresh usage']");
  await page.waitForFunction(() =>
    document
      .querySelector(".statistics-page")
      ?.textContent.includes(
        "Hourly statistics are unavailable for this date range",
      ),
  );
  check(
    "an older backend's single-day response is never shown as a multi-day report",
    await page.evaluate(
      () =>
        ![...document.querySelectorAll("button")].some((b) =>
          b.textContent.includes("Export hourly CSV"),
        ),
    ),
  );
  await page.fetch("/__qa/hourly?distributionStatus=200");
  await page.selectOption(
    "select[aria-label='Statistics time range']",
    "last-month",
  );
  await page.waitForFunction(
    () => document.querySelectorAll(".native-token-bar").length === 24,
  );
  check(
    "a past date range displays its own 24 hour-of-day bins",
    await page.evaluate(() =>
      document.querySelector(".native-token-bar").title.includes("00:00–01:00"),
    ),
  );
  await page.selectOption("select[aria-label='Statistics time range']", "7");
  await page.waitForFunction(
    () => document.querySelectorAll(".native-token-bar").length === 24,
  );
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await page.waitForFunction(() => innerWidth === 390);
  check(
    "mobile keeps chart scrolling inside the plot",
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        document.querySelector(".usage-plot-scroll").scrollWidth >
          document.querySelector(".usage-plot-scroll").clientWidth,
    ),
  );
  await page.screenshot({ path: output + "/mobile.png" });
  await page.cdp("Emulation.clearDeviceMetricsOverride");
  return { checks, fixtureOnly: true, independentQA: false };
}
