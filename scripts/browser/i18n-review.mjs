// Run with mobile-fixture-server.mjs --context-usage --inline-composer.
export async function verifyI18n({ page, output }) {
  const checks = [];
  const check = (ok, name) => {
    if (!ok) throw Error(name);
    checks.push(name);
    console.log("PASS", name);
  };
  const base = "http://127.0.0.1:4484",
    direct = base + "/#/chat/direct/33333333-3333-4333-8333-333333333333",
    group = base + "/#/chat/groups/44444444-4444-4444-8444-444444444444";
  const language = async (locale) => {
    await page.click("button.profile-button");
    await page.selectOption(".language-select select", locale);
    await page.waitForFunction(
      (l) => document.documentElement.lang === l,
      locale,
    );
    await page.click("dialog.modal .modal-heading button");
  };
  await page.goto(direct);
  await page.reload();
  await page.waitForSelector(".group-rich-editor");
  await language("en");
  check(
    await page.evaluate(() =>
      document.querySelector(".nav-items").textContent.includes("Runtimes"),
    ),
    "navigation uses Multica terminology",
  );
  await page.fill(".group-rich-editor", "发送 · English draft");
  await page.press(".group-rich-editor", "End");
  await page.evaluate(() => {
    window.__i18nEditor = document.querySelector(".group-rich-editor");
    window.__i18nHTML = window.__i18nEditor.innerHTML;
    window.__i18nText = window.__i18nEditor.textContent;
    const s = getSelection(),
      r = document.createRange();
    r.selectNodeContents(window.__i18nEditor);
    r.setEnd(s.anchorNode, s.anchorOffset);
    window.__i18nCaret = r.toString();
  });
  await language("zh-CN");
  check(
    await page.evaluate(
      () =>
        document.querySelector(".group-rich-editor") === window.__i18nEditor &&
        window.__i18nEditor.innerHTML === window.__i18nHTML,
    ),
    "direct editor DOM and draft survive language switching",
  );
  check(
    await page.evaluate(() =>
      document.querySelector(".nav-items").textContent.includes("统计"),
    ),
    "Chinese UI remains available",
  );
  await page.focus(".group-rich-editor");
  check(
    await page.evaluate(() => {
      const e = document.querySelector(".group-rich-editor"),
        s = getSelection(),
        r = document.createRange();
      if (!e.contains(s.anchorNode)) return false;
      r.selectNodeContents(e);
      r.setEnd(s.anchorNode, s.anchorOffset);
      return r.toString() === window.__i18nCaret;
    }),
    "direct caret survives switching",
  );
  await language("en");
  await page.focus(".group-rich-editor");
  await page.press(".group-rich-editor", "End");
  await page.evaluate(() => {
    const d = new DataTransfer(),
      bytes = Uint8Array.from(
        atob(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jG9kAAAAASUVORK5CYII=",
        ),
        (c) => c.charCodeAt(0),
      );
    d.items.add(new File([bytes], "i18n.png", { type: "image/png" }));
    document.querySelector(".group-rich-editor").dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: d,
      }),
    );
  });
  await page.waitForSelector(".group-rich-editor [data-image-id] img");
  const image = await page.evaluate(
    () =>
      document.querySelector(".group-rich-editor [data-image-id]").dataset
        .imageId,
  );
  await language("zh-CN");
  await language("en");
  check(
    await page.evaluate(
      (id) =>
        document.querySelector(".group-rich-editor [data-image-id]")?.dataset
          .imageId === id,
      image,
    ),
    "inline image identity survives switching",
  );
  await page.reload();
  await page.waitForSelector(".group-rich-editor [data-image-id] img");
  check(
    await page.evaluate(
      () =>
        document.documentElement.lang === "en" &&
        document
          .querySelector(".group-rich-editor")
          .textContent.includes("发送"),
    ),
    "language preference and original draft survive reload",
  );
  await page.goto(group);
  await page.waitForSelector(".issue-group-room .group-rich-editor");
  await page.fill(".group-rich-editor", "群聊中文 · English");
  await page.evaluate(() => {
    window.__i18nGroupEditor = document.querySelector(".group-rich-editor");
    window.__i18nGroupHTML = window.__i18nGroupEditor.innerHTML;
  });
  await language("zh-CN");
  await language("en");
  check(
    await page.evaluate(
      () =>
        document.querySelector(".group-rich-editor") ===
          window.__i18nGroupEditor &&
        window.__i18nGroupEditor.innerHTML === window.__i18nGroupHTML,
    ),
    "group editor and original-language content survive switching",
  );
  await page.focus(".group-rich-editor");
  await page.press(".group-rich-editor", "End");
  await page.keyboard.insertText(" @");
  await page.waitForSelector("#group-mention-options");
  check(
    await page.evaluate(() =>
      document
        .querySelector("#group-mention-options")
        .textContent.includes("Mika"),
    ),
    "member mentions remain available in English",
  );
  await page.press(".group-rich-editor", "Escape");
  await page.fill(".group-rich-editor", "");
  await page.goto(direct);
  await page.waitForSelector(".group-rich-editor");
  await page.click('button[aria-label="Remote desktop"]');
  await page.waitForSelector(".remote-desktop-panel");
  check(
    await page.evaluate(() =>
      document
        .querySelector(".remote-desktop-panel")
        .textContent.includes("Runtime IP"),
    ),
    "VNC controls are localized",
  );
  const routes = [
    ["/agents", "Agent"],
    ["/tools/mcp", "MCP"],
    ["/tools/skills", "Skills"],
    ["/workspace/projects", "Project"],
    ["/workspace/issues", "Issue"],
    ["/workspace/automations", "Autopilot"],
    ["/runtimes", "Runtime"],
  ];
  for (const [route, term] of routes) {
    await page.goto(base + "/#" + route);
    await page.waitForFunction(
      (expected) =>
        document.querySelector(".live-app")?.textContent.includes(expected),
      term,
    );
    check(true, route + " exposes English interface");
  }
  await page.goto(base + "/#/statistics/quota");
  await page.waitForSelector(".quota-page .query-history tbody tr");
  const quota = () =>
    page.evaluate(
      () =>
        Object.keys(localStorage)
          .filter((k) => k.startsWith("acs-query-history:v1:"))
          .flatMap((k) => JSON.parse(localStorage.getItem(k)))
          .filter((r) => r.kind === "quota")[0],
    );
  const before = await quota();
  await language("zh-CN");
  await page.reload();
  await page.waitForSelector(".quota-page .query-history tbody tr");
  const after = await quota();
  check(
    before.params.scope === after.params.scope &&
      JSON.stringify(Object.keys(before.numbers).sort()) ===
        JSON.stringify(Object.keys(after.numbers).sort()),
    "quota snapshot keys and scope stay stable across languages",
  );
  await language("en");
  await page.goto(base + "/#/statistics/usage");
  await page.waitForSelector(".usage-live-metrics .token-count");
  check(
    await page.evaluate(() =>
      document
        .querySelector(".statistics-page")
        .textContent.includes("Export CSV"),
    ),
    "Token statistics and export controls are localized",
  );
  await page.selectOption('select[aria-label="Token number format"]', "exact");
  check(
    await page.evaluate(() =>
      document
        .querySelector(".usage-live-metrics strong")
        .textContent.includes(","),
    ),
    "English exact Token values retain precision",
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
    check(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      `English statistics fit ${width}x${height}`,
    );
  }
  const fs = await import("node:fs/promises");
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

export async function verifyI18nSessionControls({ page, otherPage, output }) {
  const checks = [];
  const check = (ok, name) => {
    if (!ok) throw Error(name);
    checks.push(name);
    console.log("PASS", name);
  };
  const direct =
    "http://127.0.0.1:4484/#/chat/direct/33333333-3333-4333-8333-333333333333";
  const change = async (p, locale) => {
    await p.click("button.profile-button");
    await p.selectOption(".language-select select", locale);
    await p.click("dialog.modal .modal-heading button");
  };
  await page.goto(direct);
  await page.reload();
  await page.waitForSelector(".group-rich-editor");
  await page.fill(".group-rich-editor", "发送 · first tab");
  await otherPage.goto(direct);
  await otherPage.waitForSelector(".group-rich-editor");
  await otherPage.fill(".group-rich-editor", "保存 · second tab");
  await change(page, "en");
  await otherPage.waitForFunction(() => document.documentElement.lang === "en");
  check(
    await otherPage.evaluate(
      () =>
        document.querySelector(".group-rich-editor").textContent ===
        "保存 · second tab",
    ),
    "cross-tab language sync preserves original draft",
  );
  await change(otherPage, "zh-CN");
  await page.waitForFunction(() => document.documentElement.lang === "zh-CN");
  check(
    await page.evaluate(
      () =>
        document.querySelector(".group-rich-editor").textContent ===
        "发送 · first tab",
    ),
    "reverse cross-tab sync preserves a separate draft",
  );
  await page.fetch("/__qa/i18n-auth?authenticated=0");
  await page.reload();
  await page.waitForSelector(".login-card .language-select select");
  await page.fill('.login-card input[type="email"]', "fixture@example.invalid");
  await page.fill('.login-card input[inputmode="numeric"]', "123456");
  await page.selectOption(".language-select select", "en");
  await page.waitForFunction(() => document.documentElement.lang === "en");
  check(
    await page.evaluate(() =>
      document
        .querySelector(".login-card")
        .textContent.includes("Sign in and continue"),
    ),
    "login labels switch to English",
  );
  check(
    await page.evaluate(
      () =>
        document.querySelector('.login-card input[type="email"]').value ===
          "fixture@example.invalid" &&
        document.querySelector('.login-card input[inputmode="numeric"]')
          .value === "123456",
    ),
    "login fields survive language switching",
  );
  await page.reload();
  await page.waitForSelector(".login-card");
  check(
    await page.evaluate(
      () =>
        document.documentElement.lang === "en" &&
        document.querySelector(".language-select select").value === "en",
    ),
    "explicit preference is restored before login",
  );
  await page.selectOption(".language-select select", "zh-CN");
  await page.waitForFunction(() => document.documentElement.lang === "zh-CN");
  check(
    await page.evaluate(() =>
      document.querySelector(".login-card").textContent.includes("登录并继续"),
    ),
    "login switches back to Chinese",
  );
  await page.fetch("/__qa/i18n-auth?authenticated=1");
  await page.reload();
  await page.waitForSelector(".group-rich-editor");
  const fs = await import("node:fs/promises");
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
