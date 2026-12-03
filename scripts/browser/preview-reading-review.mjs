export async function verifyPreviewReading({ page, output, screenshot }) {
  const fs = await import("node:fs");
  const checks = [],
    positions = {};
  const persist = () =>
    fs.writeFileSync(
      output,
      JSON.stringify(
        {
          checks,
          positions,
          independentQA: false,
          productionAuthenticatedReplay: false,
          method:
            "built app with synthetic attachment HTTP contracts, actual pointer scrolling and browser reloads",
        },
        null,
        2,
      ) + "\n",
    );
  const check = (ok, label) => {
    if (!ok) throw Error(label);
    checks.push(label);
    persist();
    console.log("PASS", label);
  };
  const near = (a, b) => Math.abs(a - b) < 4;
  const open = (name) => page.click(`.file-card:has-text("${name}")`),
    close = () => page.click('button[aria-label="Close dialog"]');
  const pos = (selector) =>
    page.evaluate((s) => {
      const e = document.querySelector(s);
      return { x: e.scrollLeft, y: e.scrollTop };
    }, selector);
  const htmlPos = () =>
    page.evaluate(() => {
      const w = document.querySelector(
        ".html-attachment-preview",
      ).contentWindow;
      return { x: w.scrollX, y: w.scrollY };
    });
  const wheel = async (selector, x, y) => {
    const point = await page.evaluate((s) => {
      const r = document.querySelector(s).getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, selector);
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(x, y);
    await page.evaluate(
      (s) =>
        new Promise((resolve) => {
          let previous = "",
            stable = 0,
            count = 0;
          const tick = () => {
            const e = document.querySelector(s),
              w = e instanceof HTMLIFrameElement ? e.contentWindow : null;
            const current = w
              ? `${w.scrollX}:${w.scrollY}`
              : `${e.scrollLeft}:${e.scrollTop}`;
            stable = current === previous ? stable + 1 : 0;
            previous = current;
            if (stable >= 5 || count++ > 120) resolve(true);
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
      selector,
    );
  };
  const restored = (selector, p) =>
    page.waitForFunction(
      ({ s, p }) => {
        const e = document.querySelector(s);
        return (
          e &&
          Math.abs(e.scrollTop - p.y) < 4 &&
          Math.abs(e.scrollLeft - p.x) < 4
        );
      },
      { s: selector, p },
    );
  const htmlReady = () =>
    page.waitForFunction(() => {
      const f = document.querySelector(".html-attachment-preview");
      return (
        f?.contentDocument?.querySelector("section") &&
        !document.querySelector(".preview-loading")
      );
    });
  await open("reading.md");
  await page.waitForSelector(".markdown-preview .markdown-heading");
  await wheel(".markdown-preview", 0, 1250);
  await page.waitForFunction(
    () => document.querySelector(".markdown-preview").scrollTop > 500,
  );
  positions.markdown = await pos(".markdown-preview");
  check(
    positions.markdown.y > 500,
    "Markdown scrolls to a real reading location",
  );
  await close();
  await open("reading.md");
  await restored(".markdown-preview", positions.markdown);
  check(true, "closing and reopening Markdown restores its vertical position");
  await page.click('loc=role:button[name="View source"]');
  await page.waitForSelector(".file-preview-text");
  await wheel(".file-preview-text", 350, 800);
  await page.waitForFunction(
    () => document.querySelector(".file-preview-text").scrollTop > 300,
  );
  positions.mdSource = await pos(".file-preview-text");
  check(
    positions.mdSource.y > 300 && positions.mdSource.x > 100,
    "source view records horizontal and vertical scroll",
  );
  await close();
  await open("reading.md");
  await restored(".file-preview-text", positions.mdSource);
  check(
    true,
    "reopening preserves the selected source mode and its own position",
  );
  await page.click('loc=role:button[name="View preview"]');
  await restored(".markdown-preview", positions.markdown);
  check(
    true,
    "switching back to Markdown restores its separate preview position",
  );
  await close();
  await open("other.md");
  await page.waitForSelector(".markdown-preview .markdown-heading");
  check(
    (await pos(".markdown-preview")).y === 0,
    "a different file starts at its own position",
  );
  await close();
  await page.reload();
  await page.waitForSelector(".file-card");
  await open("reading.md");
  await restored(".markdown-preview", positions.markdown);
  check(true, "Markdown reading state survives a full document reload");
  await close();
  await open("reading.html");
  await htmlReady();
  check(
    await page.evaluate(() => {
      const f = document.querySelector(".html-attachment-preview");
      return (
        !f.sandbox.contains("allow-scripts") &&
        f.contentDocument
          .querySelector('meta[http-equiv="Content-Security-Policy"]')
          .content.includes("script-src 'none'") &&
        !document.body.dataset.previewAttack
      );
    }),
    "HTML retains sandbox and CSP script blocking while parent observes scrolling",
  );
  const control = JSON.parse((await page.fetch("/__qa/preview-reading")).body);
  check(
    control.attacks === 0,
    "HTML embedded scripts, event handlers and remote image requests remain blocked",
  );
  await wheel(".html-attachment-preview", 0, 1450);
  await page.waitForFunction(
    () =>
      document.querySelector(".html-attachment-preview").contentWindow.scrollY >
      700,
  );
  positions.html = await htmlPos();
  await close();
  await open("reading.html");
  await htmlReady();
  await page.waitForFunction(
    (p) =>
      Math.abs(
        document.querySelector(".html-attachment-preview").contentWindow
          .scrollY - p.y,
      ) < 4,
    positions.html,
  );
  check(
    true,
    "HTML inner document scroll restores after closing and reopening",
  );
  if (screenshot) await page.screenshot({ path: screenshot });
  await page.click('loc=role:button[name="View source"]');
  await page.waitForSelector(".file-preview-text");
  await wheel(".file-preview-text", 600, 0);
  await page.waitForFunction(
    () => document.querySelector(".file-preview-text").scrollLeft > 100,
  );
  positions.htmlSource = await pos(".file-preview-text");
  await close();
  await open("reading.html");
  await restored(".file-preview-text", positions.htmlSource);
  check(
    true,
    "HTML source mode and horizontal reading location survive reopening",
  );
  await page.click('loc=role:button[name="View preview"]');
  await htmlReady();
  await page.waitForFunction(
    (p) =>
      Math.abs(
        document.querySelector(".html-attachment-preview").contentWindow
          .scrollY - p.y,
      ) < 4,
    positions.html,
  );
  check(
    true,
    "HTML source and rendered document maintain separate reading locations",
  );
  await close();
  await open("reading.png");
  await page.waitForFunction(
    () => document.querySelector(".file-preview-image")?.naturalWidth === 1600,
  );
  await page.click('loc=role:button[name="Original size"]');
  await page.waitForSelector(".image-preview-canvas.original-size");
  await wheel(".image-preview-canvas", 250, 420);
  await page.waitForFunction(
    () => document.querySelector(".image-preview-canvas").scrollTop > 150,
  );
  positions.image = await pos(".image-preview-canvas");
  check(
    positions.image.x > 100 && positions.image.y > 150,
    "original-size image can be panned horizontally and vertically",
  );
  await close();
  await open("reading.png");
  await page.waitForSelector(".image-preview-canvas.original-size");
  await restored(".image-preview-canvas", positions.image);
  check(
    true,
    "image original-size mode and pan position restore after reopening",
  );
  await close();
  await page.reload();
  await page.waitForSelector(".file-card");
  await open("reading.png");
  await page.waitForSelector(".image-preview-canvas.original-size");
  await restored(".image-preview-canvas", positions.image);
  check(
    true,
    "image pan and view mode survive a document reload and fresh byte loading",
  );
  await close();
  await open("reading.txt");
  await page.waitForSelector(".file-preview-text");
  await wheel(".file-preview-text", 220, 900);
  await page.waitForFunction(
    () => document.querySelector(".file-preview-text").scrollTop > 500,
  );
  positions.text = await pos(".file-preview-text");
  await close();
  await open("reading.txt");
  await restored(".file-preview-text", positions.text);
  check(true, "plain text restores horizontal and vertical position");
  await close();
  await page.click('[data-conversation-kind="group"]');
  await page.waitForSelector(".file-card");
  await open("reading.md");
  await restored(".markdown-preview", positions.markdown);
  check(
    true,
    "group chat uses the same file reading state within the same workspace",
  );
  await close();
  await page.fetch("/__qa/preview-reading?denied=true");
  await open("reading.md");
  await page.waitForSelector('dialog [role="alert"]');
  check(
    await page.evaluate(() => !document.querySelector(".markdown-preview")),
    "remembered reading state does not bypass attachment permission validation",
  );
  await close();
  await page.fetch("/__qa/preview-reading?denied=false");
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await open("reading.html");
  await htmlReady();
  await page.waitForFunction(
    (p) =>
      Math.abs(
        document.querySelector(".html-attachment-preview").contentWindow
          .scrollY - p.y,
      ) < 4,
    positions.html,
  );
  check(true, "mobile viewport restores the HTML reading position");
  await close();
  await page.cdp("Emulation.clearDeviceMetricsOverride");
  persist();
  return { checks, positions };
}

export async function verifyHTMLNavigation({ page, output }) {
  const fs = await import("node:fs");
  const evidence = JSON.parse(fs.readFileSync(output, "utf8"));
  const check = (ok, label) => {
    if (!ok) throw Error(label);
    evidence.checks.push(label);
    fs.writeFileSync(output, JSON.stringify(evidence, null, 2) + "\n");
    console.log("PASS", label);
  };
  const original = evidence.positions.html;
  await page.reload();
  await page.waitForSelector(".file-card");
  await page.click('.file-card:has-text("reading.html")');
  await page.waitForFunction((p) => {
    const f = document.querySelector(".html-attachment-preview");
    return (
      f?.contentDocument?.querySelector("section") &&
      Math.abs(f.contentWindow.scrollY - p.y) < 4
    );
  }, original);
  check(
    true,
    "final build restores the saved HTML reading position with document-scoped scroll listeners",
  );
  await page.evaluate(() => {
    window.__previewErrors = [];
    window.__previewForeignLoaded = false;
    window.addEventListener("error", (e) =>
      window.__previewErrors.push(e.message),
    );
    const frame = document.querySelector(".html-attachment-preview");
    frame.addEventListener(
      "load",
      () => {
        window.__previewForeignLoaded = true;
      },
      { once: true },
    );
    frame.removeAttribute("srcdoc");
    frame.src = "http://127.0.0.1:4484/";
  });
  await page.waitForFunction(() => window.__previewForeignLoaded === true);
  check(
    await page.evaluate(
      () =>
        document.querySelector(".html-attachment-preview")?.contentDocument ===
          null &&
        window.__previewErrors.length === 0 &&
        !!document.querySelector("dialog[open]"),
    ),
    "a frame navigating to a different origin stops old-document observation without crashing",
  );
  await page.click('button[aria-label="Close dialog"]');
  await page.click('.file-card:has-text("reading.html")');
  await page.waitForFunction((p) => {
    const f = document.querySelector(".html-attachment-preview");
    return (
      f?.contentDocument?.querySelector("section") &&
      Math.abs(f.contentWindow.scrollY - p.y) < 4
    );
  }, original);
  check(
    true,
    "navigating away from an HTML document does not overwrite its saved position",
  );
  await page.click('button[aria-label="Close dialog"]');
  return { checks: evidence.checks.length };
}

export async function verifyHTMLScroll({ page, output }) {
  const fs = await import("node:fs"),
    evidence = JSON.parse(fs.readFileSync(output, "utf8"));
  await page.click('.file-card:has-text("reading.html")');
  await page.waitForFunction((p) => {
    const f = document.querySelector(".html-attachment-preview");
    return (
      f?.contentDocument?.querySelector("section") &&
      Math.abs(f.contentWindow.scrollY - p.y) < 4
    );
  }, evidence.positions.html);
  const point = await page.evaluate(() => {
    const r = document
      .querySelector(".html-attachment-preview")
      .getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.move(point.x, point.y);
  await page.mouse.wheel(0, 500);
  const target = evidence.positions.html.y + 500;
  await page.waitForFunction(
    (y) =>
      Math.abs(
        document.querySelector(".html-attachment-preview").contentWindow
          .scrollY - y,
      ) < 4,
    target,
  );
  await page.click('button[aria-label="Close dialog"]');
  await page.click('.file-card:has-text("reading.html")');
  await page.waitForFunction((y) => {
    const f = document.querySelector(".html-attachment-preview");
    return (
      f?.contentDocument?.querySelector("section") &&
      Math.abs(f.contentWindow.scrollY - y) < 4
    );
  }, target);
  evidence.checks.push(
    "final document scroll listener records new wheel scrolling and restores the updated position",
  );
  evidence.positions.html = { x: 0, y: target };
  fs.writeFileSync(output, JSON.stringify(evidence, null, 2) + "\n");
  await page.click('button[aria-label="Close dialog"]');
  return { checks: evidence.checks.length };
}
