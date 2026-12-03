// Isolated UI fixture --history-navigation. Never contacts real Agents.
export async function verifyHistoryNavigation({ page, output, screenshot }) {
  const checks = [];
  const check = (ok, name) => {
    if (!ok) throw Error(name);
    checks.push(name);
    console.log("PASS", name);
  };
  const base = "http://127.0.0.1:4484",
    direct = base + "/#/chat/direct/33333333-3333-4333-8333-333333333333";
  const rail = ".chat-message-rail",
    jump = ".chat-jump-latest";
  const stats = () =>
    page.evaluate(() => {
      const e = document.querySelector(".chat-history-frame>.messages");
      return {
        top: e.scrollTop,
        gap: e.scrollHeight - e.clientHeight - e.scrollTop,
        rows: e.querySelectorAll("[data-message-id]").length,
        range: Number(
          document
            .querySelector(".chat-message-rail")
            ?.getAttribute("aria-valuemax"),
        ),
        ticks: document.querySelectorAll(".chat-rail-tick").length,
      };
    });
  const top = async () => {
    await page.evaluate(() =>
      document
        .querySelector(".chat-history-frame>.messages")
        .scrollTo({ top: 0, behavior: "instant" }),
    );
    await page.waitForSelector(jump);
  };
  const latest = async () => {
    await page.click(jump);
    await page.waitForFunction(
      () => !document.querySelector(".chat-jump-latest"),
    );
  };
  const row = (n) => `99000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const appended = async (n) => {
    await page.fetch("/__qa/navigation?count=" + n);
    await page.waitForSelector(`[data-message-id="${row(n)}"]`, {
      timeout: 20000,
    });
  };
  await page.fetch("/__qa/navigation?count=80");
  await page.goto(direct);
  await page.reload();
  await page.waitForSelector(rail);
  check(
    (await stats()).rows === 20 && (await stats()).range === 10,
    "first page navigator contains exactly the loaded user questions",
  );
  check(
    !(await page.evaluate(
      () => !!document.querySelector(".chat-jump-latest"),
    )) && (await stats()).gap < 3,
    "latest arrow is hidden while already at the bottom",
  );
  const pointer = await page.evaluate(() => {
    const r = document.querySelector(".messages").getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.wheel(0, -600);
  await page.waitForSelector(jump);
  check(
    (await stats()).gap > 100,
    "native wheel scrolling reveals the centered latest-message arrow",
  );
  await top();
  await page.hover(rail);
  await page.waitForSelector(".chat-rail-preview");
  check(
    await page.evaluate(
      () =>
        document
          .querySelector(".chat-rail-preview")
          .textContent.includes("测试提问") &&
        document
          .querySelector(".chat-rail-preview")
          .textContent.includes("已加载"),
    ),
    "rail hover previews the real question and states the loaded-history scope",
  );
  await page.click(rail);
  check(
    await page.evaluate(() => {
      const e = document.querySelector(".messages"),
        nodes = [...e.querySelectorAll(".message.mine[data-message-id]")],
        i =
          Number(
            document
              .querySelector(".chat-message-rail")
              .getAttribute("aria-valuenow"),
          ) - 1,
        r = nodes[i].getBoundingClientRect(),
        s = e.getBoundingClientRect();
      return r.top >= s.top - 1 && r.bottom <= s.bottom + 1;
    }),
    "clicking the rail locates the selected question",
  );
  await page.press(rail, "Home");
  check(
    (await stats()).top < 100,
    "keyboard Home locates the first loaded question",
  );
  await page.press(rail, "End");
  check(
    (await stats()).range ===
      Number(
        await page.evaluate(() =>
          document
            .querySelector(".chat-message-rail")
            .getAttribute("aria-valuenow"),
        ),
      ),
    "keyboard End locates the last loaded question",
  );
  await page.press(rail, "Home");
  await page.waitForSelector(jump);
  await latest();
  check(
    (await stats()).gap < 3,
    "latest arrow jumps to the actual bottom and hides immediately",
  );
  await appended(82);
  check(
    (await stats()).gap < 3,
    "new replies remain followed after returning to latest",
  );
  await top();
  const before = await stats();
  await appended(84);
  check(
    Math.abs((await stats()).top - before.top) < 3 &&
      (await page.evaluate(
        () => !!document.querySelector(".chat-jump-latest"),
      )),
    "new messages do not pull the reader away from older messages",
  );
  const anchor = await page.evaluate(() => {
    const e = document.querySelector(".messages"),
      r = e.querySelector("[data-message-id]");
    return { id: r.dataset.messageId, top: r.getBoundingClientRect().top };
  });
  const beforeLoadRange = (await stats()).range;
  await page.click(".load-earlier");
  await page.waitForFunction(
    () =>
      Number(
        document
          .querySelector(".chat-message-rail")
          .getAttribute("aria-valuemax"),
      ) > 20,
  );
  check(
    await page.evaluate(
      (a) =>
        Math.abs(
          document
            .querySelector(`[data-message-id="${a.id}"]`)
            .getBoundingClientRect().top - a.top,
        ) < 4,
      anchor,
    ),
    "prepending older messages preserves the current reading position",
  );
  check(
    (await stats()).range === beforeLoadRange + 25,
    "navigation expands to include newly loaded questions",
  );
  await top();
  await page.click(".load-earlier");
  await page.waitForFunction(
    () =>
      Number(
        document
          .querySelector(".chat-message-rail")
          .getAttribute("aria-valuemax"),
      ) === 42,
  );
  check(
    (await stats()).ticks === 40,
    "long loaded histories bound the visual markers while retaining every question in keyboard navigation",
  );
  await page.focus(rail);
  await page.press(rail, "Home");
  await page.press(rail, "ArrowDown");
  check(
    await page.evaluate(
      () =>
        document
          .querySelector(".chat-message-rail")
          .getAttribute("aria-valuenow") === "2",
    ),
    "keyboard arrows can select every question, including sampled marker gaps",
  );
  await page.press(rail, "Escape");
  check(
    !(await page.evaluate(
      () => !!document.querySelector(".chat-rail-preview"),
    )),
    "Escape dismisses the question preview",
  );
  await page.click('[data-conversation-kind="group"]');
  await page.waitForSelector(".issue-group-room .chat-message-rail");
  check(
    (await stats()).range === 10,
    "group chat has its own loaded-question navigator",
  );
  await top();
  await page.hover(rail);
  await page.click(rail);
  await page.waitForSelector(jump);
  await latest();
  check(
    (await stats()).gap < 3,
    "group navigation and latest arrow locate messages correctly",
  );
  await top();
  const groupBefore = await stats();
  await appended(86);
  check(
    Math.abs((await stats()).top - groupBefore.top) < 3,
    "group background replies preserve an older reading position",
  );
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width: 375,
    height: 812,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await page.waitForSelector(jump);
  check(
    await page.evaluate(() => {
      const r = document
          .querySelector(".chat-jump-latest")
          .getBoundingClientRect(),
        c = document.querySelector(".composer-wrap").getBoundingClientRect(),
        s = document
          .querySelector(".chat-history-frame")
          .getBoundingClientRect(),
        rail = document
          .querySelector(".chat-message-rail")
          .getBoundingClientRect();
      return (
        r.width >= 44 &&
        r.height >= 44 &&
        Math.abs(r.x + r.width / 2 - (s.x + s.width / 2)) < 2 &&
        r.bottom <= c.top &&
        rail.width >= 44 &&
        rail.height >= 44 &&
        rail.right <= innerWidth &&
        document.documentElement.scrollWidth <= innerWidth
      );
    }),
    "mobile controls stay centered above the composer, have touch-size targets and do not overflow",
  );
  const position = await page.evaluate(() => {
    const r = document
      .querySelector(".chat-message-rail")
      .getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height * 0.3 };
  });
  await page.cdp("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [position],
  });
  await page.cdp("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  check(
    await page.evaluate(
      () =>
        Number(
          document
            .querySelector(".chat-message-rail")
            .getAttribute("aria-valuenow"),
        ) >= 2,
    ),
    "touch interaction selects and locates a question without hover",
  );
  await page.cdp("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await page.focus(rail);
  await page.press(rail, "Home");
  await page.waitForSelector(jump);
  await latest();
  check(
    (await stats()).gap < 3,
    "reduced-motion preference retains immediate and reliable latest navigation",
  );
  await page.cdp("Emulation.clearDeviceMetricsOverride");
  await page.cdp("Emulation.setEmulatedMedia", { features: [] });
  await page.hover(".messages");
  await top();
  await page.hover(rail);
  await page.waitForSelector(".chat-rail-preview");
  await page.screenshot({ path: screenshot });
  await page.fetch("/__qa/navigation?count=0");
  await page.reload();
  await page.waitForSelector(".group-rich-editor");
  check(
    !(await page.evaluate(
      () => !!document.querySelector(".chat-message-rail,.chat-jump-latest"),
    )),
    "empty conversations hide both navigation controls",
  );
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
