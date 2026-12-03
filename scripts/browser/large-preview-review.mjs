// Built application, synthetic streamed HTML; no real workspace credentials.
export async function verifyLargePreview({ page, output, screenshot }) {
  const checks = [],
    progress = [];
  const check = (value, label) => {
    if (!value) throw Error(label);
    checks.push(label);
    console.log("PASS", label);
  };
  const control = async (q = "") =>
    JSON.parse((await page.fetch("/__qa/large-preview?" + q)).body);
  const close = () => page.click('button[aria-label="Close dialog"]');
  const open = (name) => page.click(`.file-card:has-text("${name}")`);
  const start = () => page.click('loc=role:button[name="Load preview"]');
  const ready = async () => {
    await page.waitForSelector(".html-attachment-preview");
    await page.waitForFunction(
      () => !document.querySelector(".preview-loading"),
    );
  };
  if (await page.evaluate(() => !!document.querySelector("dialog[open]")))
    await close();
  await control("status=200&chunkDelay=100");
  const before = (await control()).reads.length;
  await open("large-report.html");
  await page.waitForSelector(".preview-manual-start");
  check(
    (await control()).reads.length === before,
    "opening a large attachment performs no content or download read before the user clicks",
  );
  await start();
  await page.waitForSelector(".preview-progress-ring[aria-valuenow]");
  const first = await page.evaluate(() =>
    Number(
      document
        .querySelector(".preview-progress-ring")
        .getAttribute("aria-valuenow"),
    ),
  );
  await page.waitForFunction(
    (n) =>
      Number(
        document
          .querySelector(".preview-progress-ring")
          ?.getAttribute("aria-valuenow"),
      ) >
      n + 2,
    first,
  );
  const next = await page.evaluate(() =>
    Number(
      document
        .querySelector(".preview-progress-ring")
        .getAttribute("aria-valuenow"),
    ),
  );
  progress.push({ first, next });
  check(
    next > first && next < 100,
    "circular progress advances with actual received bytes before completion",
  );
  await page.click('loc=role:button[name="Cancel loading"]');
  await page.waitForSelector(".preview-manual-start");
  check(
    (await control()).reads.at(-1).aborted,
    "cancel stops the transfer and restores the manual load button",
  );
  await start();
  await ready();
  await page.waitForSelector("#large-ready");
  check(
    await page.evaluate(
      () =>
        !!document.querySelector("iframe.html-attachment-preview") &&
        !document.querySelector(".preview-loading"),
    ),
    "a complete HTML document larger than 2 MiB renders after retry",
  );
  check(
    await page.evaluate(() => {
      const f = document.querySelector("iframe.html-attachment-preview");
      return (
        !f.sandbox.contains("allow-scripts") &&
        f.contentDocument
          .querySelector('meta[http-equiv="Content-Security-Policy"]')
          .content.includes("script-src 'none'") &&
        !document.body.dataset.previewAttack
      );
    }),
    "HTML keeps scripts blocked by sandbox and CSP and cannot execute its embedded host-page attack",
  );
  await page.click('loc=role:button[name="View source"]');
  check(
    await page.evaluate(
      () =>
        document.querySelector(".file-preview-text")?.textContent.length >
        3 * 1024 * 1024,
    ),
    "source view contains the full large file without truncation",
  );
  await close();
  const unknownBefore = (await control()).reads.length;
  await open("unknown-size.html");
  await page.waitForSelector(".preview-manual-start");
  const unknown = (await control()).reads
    .slice(unknownBefore)
    .filter((r) => r.path.includes("000000000002"));
  check(
    unknown.some((r) => r.path.endsWith("/content")) &&
      !unknown.some((r) => r.path.endsWith("/download")),
    "an automatic 413 falls back to a manual action without automatically fetching the original",
  );
  await start();
  await page.waitForSelector(".preview-progress-ring.is-indeterminate");
  check(
    await page.evaluate(
      () =>
        !document
          .querySelector(".preview-progress-ring")
          .hasAttribute("aria-valuenow"),
    ),
    "unknown transfer size shows a spinning circle without a fabricated percentage",
  );
  await ready();
  await close();
  await control("status=403");
  await open("large-report.html");
  await start();
  await page.waitForSelector('dialog [role="alert"]');
  check(
    await page.evaluate(
      () => !document.querySelector("iframe.html-attachment-preview"),
    ),
    "permission denial shows an error and never creates a preview frame",
  );
  await control("status=200");
  await page.click('loc=role:button[name="Reload"]');
  await ready();
  await page.waitForSelector("#large-ready");
  check(
    await page.evaluate(
      () =>
        !!document.querySelector("iframe.html-attachment-preview") &&
        !document.querySelector(".preview-loading"),
    ),
    "a failed load can retry successfully after access recovers",
  );
  await close();
  await open("large-report.html");
  await page.waitForSelector(".preview-manual-start");
  await start();
  await page.waitForSelector(".preview-progress-ring[aria-valuenow]");
  await close();
  check(
    (await control()).reads.at(-1).aborted,
    "closing the preview cancels a running large-file download",
  );
  await open("too-large.html");
  await page.waitForSelector('dialog [role="alert"]');
  check(
    !(await control()).reads.some((r) => r.path.includes("000000000004")),
    "files over the 32 MiB manual bound are rejected without downloading",
  );
  await close();
  await open("small-report.html");
  await ready();
  await page.waitForSelector("#small-ready");
  check(
    await page.evaluate(
      () =>
        !!document.querySelector("iframe.html-attachment-preview") &&
        !document.querySelector(".preview-manual-start"),
    ),
    "small HTML keeps automatic preview without a second click",
  );
  await close();
  await control("chunkDelay=200");
  await open("large-report.html");
  await start();
  await page.waitForSelector(".preview-progress-ring[aria-valuenow]");
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.waitForFunction(() => innerWidth === 390);
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  });
  check(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        document.querySelector("dialog").getBoundingClientRect().width <=
          innerWidth,
    ),
    "manual preview and its progress circle fit a 390-pixel phone viewport",
  );
  if (screenshot) await page.screenshot({ path: screenshot });
  await page.cdp("Emulation.clearDeviceMetricsOverride");
  await close();
  const result = {
    checks,
    progress,
    fixture: true,
    independentQA: false,
    productionAuthenticatedReplay: false,
  };
  await (
    await import("node:fs/promises")
  ).writeFile(output, JSON.stringify(result, null, 2) + "\n");
  return result;
}
