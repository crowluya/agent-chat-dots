// Run with ego-browser against mobile-fixture-server.mjs after npm run build.
// In an existing task space: await checkMobileQuota(page).
import assert from "node:assert/strict";

export async function checkMobileQuota(page) {
  const evidence = [];
  await page.evaluate(() => document.getElementById("root")?.remove());
  const setMode = async (mode) => {
    const response = await page.fetch(`/__qa/quota?mode=${mode}`);
    assert.equal(response.status, 200);
  };
  const load = async (mode, width, height = 812) => {
    await setMode(mode);
    await page.evaluate(
      ({ width, height }) => {
        let frame = document.getElementById("quota-mobile");
        if (!frame) {
          frame = document.createElement("iframe");
          frame.id = "quota-mobile";
          frame.title = "隔离手机额度验证";
          document.body.append(frame);
        }
        Object.assign(frame.style, {
          position: "fixed",
          top: "0",
          left: "0",
          width: `${width}px`,
          height: `${height}px`,
          border: "0",
          zIndex: "99999",
        });
        return new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error("quota iframe load timeout")),
            10000,
          );
          frame.onload = () => {
            clearTimeout(timer);
            resolve();
          };
          frame.src = `/?quotaQA=${Date.now()}#/statistics/quota`;
        });
      },
      { width, height },
    );
    await page.waitForFunction(
      () => {
        const doc = document.getElementById("quota-mobile")?.contentDocument;
        return (
          !!doc?.querySelector(".quota-provider, .quota-page [role=alert]") &&
          !doc?.querySelector(".quota-page .page-heading button:disabled")
        );
      },
      undefined,
      { timeout: 10000 },
    );
    return page.evaluate(() => {
      const frame = document.getElementById("quota-mobile"),
        doc = frame.contentDocument;
      const rect = (selector) => {
        const r = doc.querySelector(selector)?.getBoundingClientRect();
        return r && { x: r.x, y: r.y, width: r.width, height: r.height };
      };
      const overflow = [...doc.querySelectorAll(".quota-page, .quota-page *")]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return (
            r.width &&
            r.height &&
            (r.left < -1 ||
              r.right > frame.contentWindow.innerWidth + 1 ||
              el.scrollWidth > el.clientWidth + 1)
          );
        })
        .map((el) => `${el.tagName}.${el.className}`);
      return {
        viewport: [
          frame.contentWindow.innerWidth,
          frame.contentWindow.innerHeight,
        ],
        sidebar: rect(".secondary"),
        content: rect(".quota-page"),
        heading: rect(".quota-page .page-heading"),
        providerHeader: rect(".quota-provider-header"),
        overflow,
        text: doc.querySelector(".quota-page").innerText,
        websiteLinks: [...doc.querySelectorAll(".quota-dashboard")].map(
          (el) => ({
            href: el.href,
            height: el.getBoundingClientRect().height,
            rel: el.rel,
          }),
        ),
        detailsOpen: doc.querySelector(".quota-reset-card-details")?.open,
        progress: [...doc.querySelectorAll(".quota-window progress")].map(
          (el) => ({ value: el.value, label: el.getAttribute("aria-label") }),
        ),
      };
    });
  };
  for (const [width, height] of [
    [320, 568],
    [375, 812],
    [390, 844],
    [430, 932],
    [760, 812],
    [768, 1024],
    [1280, 900],
  ]) {
    const result = await load("ready", width, height);
    assert.deepEqual(result.overflow, [], `ready ${width}: overflow`);
    if (width <= 760) {
      assert.equal(result.sidebar.height, 60);
      assert.ok(result.content.height >= height - 180, `content ${width}`);
      assert.equal(result.heading.height, 44);
    }
    assert.equal(result.websiteLinks.length, 3);
    assert.ok(
      result.websiteLinks.every(
        (link) =>
          link.height >= 44 &&
          link.href.startsWith("https:") &&
          link.rel.includes("noopener"),
      ),
    );
    assert.ok(result.text.includes("额外 credits：0"));
    assert.deepEqual(
      result.progress.map((p) => p.value),
      [12.5, 68, 74, 38],
    );
    assert.ok(result.progress.every((p) => p.label.includes("剩余")));
    assert.ok(result.text.includes("剩余 680 / 1,000 次"));
    assert.equal(result.detailsOpen, false);
    evidence.push({ mode: "ready", ...result });
    console.log(`quota layout ready ${width} passed`);
  }
  for (const mode of ["long", "mixed", "unconfigured", "unknown"]) {
    const result = await load(mode, 320, 568);
    assert.deepEqual(result.overflow, [], `${mode}: overflow`);
    assert.equal(result.websiteLinks.length, 3);
    if (mode === "mixed") {
      for (const text of [
        "查询限流",
        "需要授权",
        "无窗口数据",
        "保留上次成功同步的数据",
        "12.5%",
      ])
        assert.ok(result.text.includes(text), text);
    }
    if (mode === "unconfigured") {
      assert.equal((result.text.match(/未关联账户/g) || []).length, 3);
      assert.ok(!result.text.includes("¥0.00"));
    }
    if (mode === "unknown") {
      for (const text of ["剩余额度未知", "¥0.00", "赠送余额", "可用张数未知"])
        assert.ok(result.text.includes(text), text);
      assert.ok(!result.text.includes("充值余额"));
    }
    evidence.push({ mode, ...result });
    console.log(`quota state ${mode} passed`);
  }
  await load("ready", 375);
  // The root fixture also has the desktop app: hide it so actions target the phone frame.
  await page.evaluate(() => {
    const root = document.getElementById("root");
    if (root) root.style.display = "none";
  });
  console.log("checking disclosures");
  await page.click(".quota-reset-card-details > summary");
  assert.equal(
    await page.evaluate(
      () =>
        document
          .getElementById("quota-mobile")
          .contentDocument.querySelector(".quota-reset-card-details").open,
    ),
    true,
  );
  await page.click(".quota-help > summary");
  assert.equal(
    await page.evaluate(
      () =>
        document
          .getElementById("quota-mobile")
          .contentDocument.querySelector(".quota-help").open,
    ),
    true,
  );
  console.log("checking refresh");
  const before = JSON.parse((await page.fetch("/__qa/quota")).body).refreshes;
  await page.evaluate(() =>
    document
      .getElementById("quota-mobile")
      .contentDocument.querySelector(".quota-page .page-heading button")
      .click(),
  );
  const busy = await page.evaluate(
    () =>
      document
        .getElementById("quota-mobile")
        .contentDocument.querySelector(".quota-page .page-heading button")
        .disabled,
  );
  assert.equal(busy, true, "refresh disables its button while pending");
  await page.waitForFunction(
    () =>
      !document
        .getElementById("quota-mobile")
        .contentDocument.querySelector(".quota-page .page-heading button")
        .disabled,
  );
  assert.equal(
    JSON.parse((await page.fetch("/__qa/quota")).body).refreshes,
    before + 1,
  );
  console.log("checking failed refresh");
  await setMode("error");
  await page.evaluate(() =>
    document
      .getElementById("quota-mobile")
      .contentDocument.querySelector(".quota-page .page-heading button")
      .click(),
  );
  await page.waitForFunction(
    () =>
      !!document
        .getElementById("quota-mobile")
        .contentDocument.querySelector('[role="alert"]'),
  );
  assert.ok(
    await page.evaluate(() => {
      const d = document.getElementById("quota-mobile").contentDocument;
      return (
        d.querySelector(".quota-provider") &&
        d.querySelector('[role="alert"]').textContent.includes("本页尚未更新")
      );
    }),
  );
  await setMode("ready");
  await page.evaluate(() =>
    document
      .getElementById("quota-mobile")
      .contentDocument.querySelector('.quota-page [role="alert"] button')
      .click(),
  );
  await page.waitForFunction(
    () =>
      !document
        .getElementById("quota-mobile")
        .contentDocument.querySelector('[role="alert"]'),
  );
  evidence.push({
    interactions: {
      resetCardsExpand: true,
      syncHelpExpand: true,
      refreshRequestCount: 1,
      disabledDuringRefreshObserved: busy,
      failedRefreshPreservesData: true,
      retryRecovers: true,
    },
  });
  const error = await load("error", 320, 568);
  assert.deepEqual(error.overflow, []);
  assert.equal(error.websiteLinks.length, 0);
  assert.ok(error.text.includes("服务商暂时不可用"));
  await setMode("ready");
  await page.evaluate(() =>
    document
      .getElementById("quota-mobile")
      .contentDocument.querySelector('.quota-page [role="alert"] button')
      .click(),
  );
  await page.waitForFunction(
    () =>
      !!document
        .getElementById("quota-mobile")
        .contentDocument.querySelector(".quota-provider"),
  );
  evidence.push({ mode: "error", ...error, retryRecovers: true });
  // Shared statistics tabs must still navigate to token usage and back.
  await page.click(".secondary .menu-item:first-of-type");
  await page.waitForFunction(
    () =>
      document.getElementById("quota-mobile").contentWindow.location.hash ===
      "#/statistics/usage",
  );
  await page.click(".secondary .menu-item:last-of-type");
  await page.waitForFunction(
    () =>
      !!document
        .getElementById("quota-mobile")
        .contentDocument.querySelector(".quota-provider"),
  );
  evidence.push({ statisticsTabRoundTrip: true });
  return evidence;
}
