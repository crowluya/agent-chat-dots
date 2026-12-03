// Run with chat-navigation-fixture.mjs, built app, ego-browser and a fresh Page.
// Author self-check only; synthetic API data, no real user writes or Agents.
export async function verifyChatNavigation({ page, output, screenshot }) {
  const base = "http://127.0.0.1:4485";
  const direct = "/chat/direct/33333333-3333-4333-8333-333333333333";
  const group = "/chat/groups/44444444-4444-4444-8444-444444444444";
  const checks = [],
    timings = [];
  const check = (value, label) => {
    if (!value) throw Error(label);
    checks.push(label);
    console.log("PASS", label);
  };
  const control = async (q) =>
    JSON.parse((await page.fetch("/__qa/chat-navigation?" + q)).body);
  const frame = () =>
    page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
  const reading = () =>
    page.evaluate(() => {
      const el = document.querySelector(".messages");
      if (!el) return null;
      const top = el.getBoundingClientRect().top;
      const anchor = [...el.querySelectorAll("[data-message-id]")].find(
        (n) => n.getBoundingClientRect().bottom > top,
      );
      return {
        id: anchor?.dataset.messageId,
        offset: anchor ? anchor.getBoundingClientRect().top - top : 0,
        rows: el.querySelectorAll("[data-message-id]").length,
        top: el.scrollTop,
        loading: !!el.querySelector(".message-empty[role=status]"),
        text: el.textContent,
        gap: el.scrollHeight - el.clientHeight - el.scrollTop,
      };
    });
  const readOlder = async () => {
    const point = await page.evaluate(() => {
      const r = document.querySelector(".messages").getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, -700);
    await page.waitForSelector(".chat-jump-latest");
    await frame();
    return reading();
  };
  const reloadPreview = async (kind) => {
    await page.waitForFunction(
      (kind) =>
        new Promise((resolve) => {
          const request = indexedDB.open("acs-chat-history", 1);
          request.onerror = () => resolve(false);
          request.onsuccess = () => {
            const db = request.result;
            const read = db
              .transaction("previews")
              .objectStore("previews")
              .get(
                JSON.stringify([
                  "navigation-fixture",
                  "qa-user",
                  "11111111-1111-4111-8111-111111111111",
                ]),
              );
            read.onsuccess = () =>
              resolve(
                !!read.result &&
                  JSON.parse(read.result.value).caches[kind]?.length > 0,
              );
            read.onerror = () => resolve(false);
            read.transaction.oncomplete = () => db.close();
          };
        }),
      kind,
    );
    await control("delay=3500");
    await page.reload();
    await page.waitForSelector(".message[data-message-id]", { timeout: 2000 });
    await frame();
    const elapsed = await page.evaluate(() => performance.now());
    const after = await reading();
    const state = await control("");
    const latest = state.reads
      .filter(
        (r) =>
          r.method === "GET" &&
          (kind === "direct"
            ? /messages\/page/.test(r.path)
            : /conversation/.test(r.path)),
      )
      .at(-1);
    check(
      elapsed < 3000 &&
        after.rows > 0 &&
        !after.loading &&
        latest &&
        !latest.finished,
      `${kind} full page reload paints a saved transcript before the 3.5-second server response`,
    );
    timings.push({ kind: `${kind}-reload`, elapsed, serverDelay: 3500 });
    await control("delay=0");
  };
  const warmModule = async (path, before) => {
    await control("delay=3500");
    await page.click(".nav-items button >> nth=1");
    await page.evaluate(() => {
      window.__chatNavCleanup?.();
      window.__chatNavMeasurement = { started: 0, painted: 0 };
      const measure = () => {
        if (
          !window.__chatNavMeasurement.started ||
          window.__chatNavMeasurement.painted ||
          !document.querySelector(".message[data-message-id]")
        )
          return;
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            if (window.__chatNavMeasurement.painted) return;
            window.__chatNavMeasurement.painted = performance.now();
            window.__chatNavCleanup();
          }),
        );
      };
      const changed = () => {
        window.__chatNavMeasurement.started = performance.now();
        measure();
      };
      const observer = new MutationObserver(measure);
      observer.observe(document.body, { childList: true, subtree: true });
      window.addEventListener("hashchange", changed);
      window.__chatNavCleanup = () => {
        observer.disconnect();
        window.removeEventListener("hashchange", changed);
      };
    });
    const start = Date.now();
    await page.click(".nav-items button >> nth=0");
    await page.waitForSelector(".message[data-message-id]", { timeout: 2000 });
    await frame();
    await page.waitForFunction(() => window.__chatNavMeasurement.painted > 0);
    const clickElapsed = Date.now() - start,
      elapsed = await page.evaluate(
        () =>
          window.__chatNavMeasurement.painted -
          window.__chatNavMeasurement.started,
      ),
      after = await reading();
    timings.push({
      kind: path.includes("groups") ? "group" : "direct",
      elapsed,
      clickElapsed,
      serverDelay: 3500,
    });
    console.log("reading restore", {
      path,
      before: {
        id: before.id,
        offset: before.offset,
        top: before.top,
        gap: before.gap,
      },
      after: {
        id: after.id,
        offset: after.offset,
        top: after.top,
        gap: after.gap,
      },
    });
    check(
      (await page.evaluate(() => location.hash)) === "#" + path,
      "desktop Chat resumes the previously selected conversation",
    );
    check(
      elapsed < 1500 && after.rows >= 20 && !after.loading,
      "cached conversation renders before its delayed server response",
    );
    check(
      after.id === before.id && Math.abs(after.offset - before.offset) < 4,
      "returning to Chat preserves the visible message and pixel offset",
    );
    check(
      !(await page.evaluate(
        () =>
          !!document.querySelector(".chat-sidebar .list-empty[role=status]"),
      )),
      "cached sidebar stays visible during background list synchronization",
    );
    return after;
  };
  await page.goto(base + "/#" + direct);
  await page.reload();
  await control("delay=0&directStatus=200&groupStatus=200");
  await page.waitForSelector(".message[data-message-id]");
  await frame();
  await reloadPreview("direct");
  const baseline = (await control("")).reads.filter(
    (r) => r.method === "POST" && /\/read$/.test(r.path),
  ).length;
  const before = await readOlder();
  await warmModule(direct, before);
  const warmReads = (await control("")).reads.filter(
    (r) => r.method === "POST" && /\/read$/.test(r.path),
  ).length;
  check(
    warmReads === baseline,
    "reopening an unchanged transcript does not resend its read acknowledgement",
  );

  await control("delay=0");
  await page.click('[data-conversation-kind="group"]');
  await page.waitForSelector(".issue-group-room .message[data-message-id]");
  await frame();
  await reloadPreview("group");
  const groupBefore = await readOlder();
  await warmModule(group, groupBefore);
  // Return through the real sidebar while the background server remains slow.
  const start = Date.now();
  await page.click('[data-conversation-kind="direct"]');
  await page.waitForSelector(".message[data-message-id]", { timeout: 2000 });
  await frame();
  check(
    Date.now() - start < 3000 && (await reading()).id === before.id,
    "switching group to direct restores its cached reading window immediately",
  );
  await control("delay=0");
  await page.click(".nav-items button >> nth=1");
  await page.fetch("/__qa/navigation?count=82");
  await page.click(".nav-items button >> nth=0");
  await page.waitForSelector(
    '[data-message-id="99000000-0000-4000-8000-000000000082"]',
    { timeout: 10000 },
  );
  check(
    (await reading()).id === before.id,
    "background synchronization merges new messages without jumping away from older reading",
  );
  await page.click(".chat-jump-latest");
  await page.waitForFunction(() => {
    const e = document.querySelector(".messages");
    return e.scrollHeight - e.clientHeight - e.scrollTop < 5;
  });
  const atBottom = await reading();
  await warmModule(direct, atBottom);
  check(
    (await reading()).gap < 5,
    "a conversation that was following latest still opens at the latest message",
  );
  await control("delay=0&directStatus=503");
  await page.waitForSelector('.connection-banner[role="alert"]', {
    timeout: 10000,
  });
  check(
    (await reading()).rows > 0 && !(await reading()).loading,
    "transient synchronization failure retains readable cached messages and reports an error",
  );
  await control("directStatus=403");
  await page.waitForFunction(
    () => !document.querySelector(".message[data-message-id]"),
    undefined,
    { timeout: 10000 },
  );
  check(
    !(await reading())?.text.includes("第 82 条"),
    "access revocation removes the cached transcript instead of trusting old authorization",
  );
  await control("directStatus=200&groupStatus=200&delay=0");
  await page.click('[data-conversation-kind="group"]');
  await page.waitForSelector(".issue-group-room .message[data-message-id]");
  await control("groupStatus=503");
  await page.waitForFunction(
    () =>
      document
        .querySelector(".issue-group-room")
        ?.textContent.includes("隔离同步失败"),
    undefined,
    { timeout: 10000 },
  );
  check(
    (await reading()).rows > 0,
    "group transient failure also preserves its cached transcript",
  );
  await control("groupStatus=403");
  await page.waitForFunction(
    () =>
      !document.querySelector(".issue-group-room .message[data-message-id]"),
    undefined,
    { timeout: 10000 },
  );
  check(
    (await reading())?.rows === 0 || !(await reading()),
    "group access revocation clears cached history",
  );
  await control("groupStatus=200&delay=0");
  await page.reload();
  await page.waitForSelector(".issue-group-room .message[data-message-id]");
  if (screenshot) await page.screenshot({ path: screenshot });
  const result = {
    checks,
    timings,
    independentQA: false,
    method:
      "built app and isolated delayed HTTP contracts; author browser self-check",
  };
  await (
    await import("node:fs/promises")
  ).writeFile(output, JSON.stringify(result, null, 2) + "\n");
  return result;
}
