// Author UI verification against the isolated mobile fixture, never Multica.
export async function verifyMetricsPush({ page }) {
  const cases = [];
  for (const kind of ["direct", "groups"]) {
    await page.fetch("/__qa/state?phase=0&speed=0");
    await page.fetch(
      "/__qa/metrics?enabled=1&offline=0&tokens=850&previous=none",
    );
    await page.goto(
      `http://127.0.0.1:4484/#/chat/${kind}/${kind === "direct" ? "33333333-3333-4333-8333-333333333333" : "44444444-4444-4444-8444-444444444444"}`,
    );
    await page.reload();
    await page.click(".tool-activity-toggle");
    await page.waitForSelector(
      '.native-chat-reply[data-metric-transport="push"]',
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector(".tool-token-speed")
          ?.getAttribute("data-speed-baseline") === "85",
      undefined,
      { timeout: 5000 },
    );
    await page.evaluate(() => {
      const original = window.fetch.bind(window);
      const qa = (window.tokenPushQA = {
        starts: [],
        delay: 1500,
        active: 0,
        completed: 0,
        max: 0,
      });
      window.fetch = async (...args) => {
        if (!/\/api\/tasks\/[^/]+\/messages/.test(String(args[0])))
          return original(...args);
        qa.starts.push(performance.now());
        qa.active++;
        qa.max = Math.max(qa.max, qa.active);
        try {
          const response = await original(...args);
          const text = await response.text();
          if (qa.delay)
            await new Promise((resolve) => setTimeout(resolve, qa.delay));
          qa.completed++;
          return new Response(text, {
            status: response.status,
            headers: { "content-type": "application/json" },
          });
        } finally {
          qa.active--;
        }
      };
    });
    await page.waitForFunction(() => window.tokenPushQA.active > 0, undefined, {
      timeout: 5000,
    });
    const start = await page.evaluate(() => performance.now());
    await page.fetch("/__qa/metrics?tokens=1700");
    await page.waitForFunction(
      () =>
        document
          .querySelector(".tool-token-speed")
          ?.getAttribute("data-speed-baseline") === "170",
      undefined,
      { timeout: 1000 },
    );
    const pushMs = await page.evaluate(
      (start) => Math.round(performance.now() - start),
      start,
    );
    await page.waitForFunction(
      () => window.tokenPushQA.completed > 0,
      undefined,
      { timeout: 4000 },
    );
    const preserved = await page.evaluate(
      () =>
        document
          .querySelector(".tool-token-speed")
          ?.getAttribute("data-speed-baseline") === "170",
    );
    if (!preserved) throw Error(`${kind}: stale REST overrode push`);
    await page.evaluate(() => {
      window.tokenPushQA.delay = 0;
    });
    await page.fetch("/__qa/metrics?tokens=none");
    await page.waitForFunction(
      () =>
        document.querySelector(".tool-token-speed")?.textContent.includes("—"),
      undefined,
      { timeout: 1000 },
    );
    await page.fetch("/__qa/metrics?offline=1&tokens=2550");
    await page.waitForSelector(
      '.native-chat-reply[data-metric-transport="poll"]',
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector(".tool-token-speed")
          ?.getAttribute("data-speed-baseline") === "255",
      undefined,
      { timeout: 3000 },
    );
    await page.evaluate(() => {
      window.tokenPushQA.starts = [];
    });
    await page.waitForFunction(
      () => window.tokenPushQA.starts.length >= 5,
      undefined,
      { timeout: 4000 },
    );
    const fallbackGaps = await page.evaluate(() =>
      window.tokenPushQA.starts
        .slice(1)
        .map((at, i) => Math.round(at - window.tokenPushQA.starts[i])),
    );
    await page.fetch("/__qa/metrics?offline=0&tokens=3400");
    await page.waitForSelector(
      '.native-chat-reply[data-metric-transport="push"]',
      { timeout: 10000 },
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector(".tool-token-speed")
          ?.getAttribute("data-speed-baseline") === "340",
      undefined,
      { timeout: 1000 },
    );
    await page.fetch("/__qa/state?phase=3");
    await page.waitForFunction(
      () => !document.querySelector(".chat-header.is-working"),
      undefined,
      { timeout: 6000 },
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector(".tool-token-speed")
          ?.getAttribute("data-speed-baseline") === "340",
      undefined,
      { timeout: 4000 },
    );
    const maxConcurrent = await page.evaluate(() => window.tokenPushQA.max);
    if (
      maxConcurrent !== 1 ||
      pushMs >= 1000 ||
      fallbackGaps.some((gap) => gap > 900)
    )
      throw Error(
        JSON.stringify({ kind, pushMs, fallbackGaps, maxConcurrent }),
      );
    cases.push({
      kind,
      pushMs,
      staleRestPreserved: preserved,
      removedSnapshot: true,
      fallbackGaps,
      reconnected: true,
      completedValue: 340,
      maxConcurrent,
    });
  }
  return cases;
}

// Real usage alone drives this badge; elapsed time cannot change its value.
export async function verifyRealMetricDisplay({ page }) {
  const results = [];
  for (const width of [320, 375]) {
    await page.cdp("Emulation.setDeviceMetricsOverride", {
      width,
      height: 812,
      deviceScaleFactor: 1,
      mobile: true,
    });
    for (const kind of ["direct", "groups"]) {
      await page.fetch("/__qa/state?phase=0&speed=0");
      await page.fetch(
        "/__qa/metrics?enabled=1&offline=0&tokens=850&previous=none&phase=complete",
      );
      await page.goto(
        `http://127.0.0.1:4484/#/chat/${kind}/${kind === "direct" ? "33333333-3333-4333-8333-333333333333" : "44444444-4444-4444-8444-444444444444"}`,
      );
      await page.reload();
      await page.click(".tool-activity-toggle");
      await page.waitForFunction(
        () =>
          document.querySelector(".tool-token-speed")?.textContent ===
          "85 toks/s",
        undefined,
        { timeout: 5000 },
      );
      const samples = await page.evaluate(async () => {
        const samples = [];
        for (let i = 0; i < 4; i++) {
          samples.push(
            document.querySelector(".tool-token-speed")?.textContent,
          );
          if (i < 3) await new Promise((r) => setTimeout(r, 1050));
        }
        return samples;
      });
      if (samples.some((s) => s !== "85 toks/s"))
        throw Error(`speed changed without usage: ${JSON.stringify(samples)}`);
      await page.fetch(
        "/__qa/metrics?phase=generating&tokens=none&previous=850",
      );
      await page.waitForFunction(
        () =>
          document.querySelector(".tool-token-speed")?.textContent ===
          "— toks/s",
        undefined,
        { timeout: 3000 },
      );
      await page.fetch("/__qa/metrics?phase=generating&tokens=1700");
      await page.waitForFunction(
        () =>
          document.querySelector(".tool-token-speed")?.textContent ===
          "170 toks/s",
        undefined,
        { timeout: 3000 },
      );
      const layout = await page.evaluate(() => {
        const badge = document.querySelector(".tool-token-speed"),
          card = badge.closest(".tool-activity"),
          b = badge.getBoundingClientRect(),
          c = card.getBoundingClientRect();
        return {
          viewport: innerWidth,
          documentWidth: document.documentElement.scrollWidth,
          originalCount: document.querySelectorAll(".tool-token-speed").length,
          comparisonCount:
            document.querySelectorAll(".tool-stream-speed").length,
          estimated: badge.dataset.speedEstimated,
          overflow:
            card.scrollWidth > card.clientWidth + 1 || b.right > c.right + 1,
        };
      });
      if (
        layout.overflow ||
        layout.documentWidth > layout.viewport ||
        layout.originalCount !== 1 ||
        layout.comparisonCount !== 0 ||
        layout.estimated !== "false"
      )
        throw Error(JSON.stringify(layout));
      await page.fetch("/__qa/metrics?phase=complete&tokens=2550");
      await page.fetch("/__qa/state?phase=3");
      await page.waitForFunction(
        () =>
          !document.querySelector(".chat-header.is-working") &&
          document.querySelector(".tool-token-speed")?.textContent ===
            "170 toks/s",
        undefined,
        { timeout: 8000 },
      );
      results.push({
        kind,
        width,
        samples,
        waiting: "unknown",
        realUpdate: 170,
        finalMeasuredRate: 170,
        layout,
        passed: true,
      });
    }
  }
  return results;
}
