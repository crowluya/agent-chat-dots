// Isolated mobile-fixture-server.mjs --context-usage, multiplier=100000.
export async function verifyTokenUsageUnits({ page, output }) {
  const checks = [];
  const check = (ok, name) => {
    if (!ok) throw Error(name);
    checks.push(name);
  };
  const metric = () =>
    page.evaluate(
      () => document.querySelector(".usage-live-metrics strong").textContent,
    );
  await page.waitForSelector(".statistics-page .query-history tbody tr");
  check((await metric()) === "1.04B", "billion totals use B");
  check(
    await page.evaluate(() =>
      document
        .querySelector(".usage-live-metrics .card")
        .textContent.includes("10.35亿"),
    ),
    "cards show Chinese equivalents",
  );
  check(
    await page.evaluate(() =>
      document
        .querySelector(".usage-live-metrics .token-count")
        .title.includes("1,035,000,000"),
    ),
    "precise totals remain available",
  );
  check(
    await page.evaluate(() =>
      [...document.querySelectorAll(".live-issue-table .token-count")].some(
        (e) => e.textContent === "345M",
      ),
    ),
    "ranking uses M",
  );
  const snapshots = () =>
    page.evaluate(() =>
      Object.keys(localStorage)
        .filter((k) => k.startsWith("acs-query-history:v1:"))
        .flatMap((k) => JSON.parse(localStorage.getItem(k)))
        .filter((r) => r.kind === "tokens"),
    );
  const before = await snapshots();
  await page.selectOption('select[aria-label="Token 数值单位"]', "chinese");
  await page.waitForFunction(
    () =>
      document.querySelector(".usage-live-metrics strong").textContent ===
      "10.35亿",
  );
  check(true, "Chinese mode shows hundred-million units");
  await page.selectOption('select[aria-label="Token 数值单位"]', "exact");
  await page.waitForFunction(
    () =>
      document.querySelector(".usage-live-metrics strong").textContent ===
      "1,035,000,000",
  );
  check(true, "exact mode shows full totals");
  check(
    (await snapshots()).length === before.length &&
      (await snapshots())[0].numbers.total === 1035000000,
    "unit changes preserve numeric snapshots without querying again",
  );
  const downloadPromise = page.waitForEvent("download");
  await page.click('button:has-text("导出 CSV")');
  const download = await downloadPromise;
  await download.saveAs(output.replace(/\.json$/, ".csv"));
  const fs = await import("node:fs/promises");
  const csv = await fs.readFile(output.replace(/\.json$/, ".csv"), "utf8");
  check(
    csv.includes('"345000000"') && csv.includes('"690000000"'),
    "CSV retains exact integer counts",
  );
  await page.fetch("/__qa/context-usage?multiplier=200000");
  await page.click('button:has-text("重新查询")');
  await page.waitForFunction(
    () =>
      document.querySelector(".usage-live-metrics strong").textContent ===
      "2,070,000,000",
  );
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".statistics-page .query-history tbody tr")
        .length >= 2,
  );
  await page.selectOption('select[aria-label="Token 数值单位"]', "auto");
  await page.click(".statistics-page .query-history input >> nth=0");
  await page.click(".statistics-page .query-history input >> nth=1");
  await page.waitForSelector(".query-difference");
  check(
    await page.evaluate(() =>
      document
        .querySelector(".query-difference")
        .textContent.includes("+1.04B"),
    ),
    "snapshot differences follow the selected unit",
  );
  check(
    await page.evaluate(
      () =>
        [...document.querySelectorAll(".query-difference dl > div")]
          .find((d) => d.querySelector("dt").textContent === "任务数")
          .querySelector(".token-count") === null,
    ),
    "task counts retain ordinary numeric units",
  );
  for (const [width, height] of [
    [375, 812],
    [812, 375],
  ]) {
    await page.cdp("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await page.selectOption('select[aria-label="Token 数值单位"]', "exact");
    check(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          [...document.querySelectorAll(".usage-live-metrics .card")].every(
            (e) => e.scrollWidth <= e.clientWidth + 1,
          ),
      ),
      `exact counts fit ${width}x${height} without page or card overflow`,
    );
  }
  await fs.writeFile(
    output,
    JSON.stringify(
      { passed: checks.length, checks, independentQA: false },
      null,
      2,
    ),
  );
  return checks;
}
