// Run mobile-fixture-server.mjs --history-speed. No live Agent or user data.
export async function verifyChatHistorySpeed({ page, output }) {
  const checks = [];
  const check = (ok, name) => {
    if (!ok) throw Error(name);
    checks.push(name);
    console.log("PASS", name);
  };
  const qa = async (query) =>
    JSON.parse((await page.fetch("/__qa/history-speed?" + query)).body);
  const direct =
    "http://127.0.0.1:4484/#/chat/direct/33333333-3333-4333-8333-333333333333";
  const directRows = () =>
    page.evaluate(
      () =>
        document.querySelectorAll(".direct-chat-room [data-message-id]").length,
    );
  const groupRows = () =>
    page.evaluate(
      () =>
        document.querySelectorAll(".issue-group-room [data-group-seq]").length,
    );
  const toGroup = () => page.click('[data-conversation-kind="group"]');
  const toDirect = () =>
    page.click('.conversation[data-conversation-kind="direct"]');
  const timedNavigation = async (selector, rows, expected) => {
    await page.evaluate(
      ({ selector, rows, expected }) => {
        window.historySpeedProbe?.observer?.disconnect();
        const probe = (window.historySpeedProbe = { start: 0, elapsed: null });
        document
          .querySelector(selector)
          .addEventListener("click", () => (probe.start = performance.now()), {
            capture: true,
            once: true,
          });
        probe.observer = new MutationObserver(() => {
          if (
            probe.start &&
            document.querySelectorAll(rows).length === expected
          ) {
            probe.elapsed = performance.now() - probe.start;
            probe.observer.disconnect();
          }
        });
        probe.observer.observe(document.body, {
          subtree: true,
          childList: true,
          characterData: true,
        });
      },
      { selector, rows, expected },
    );
    await page.click(selector);
    await page.waitForFunction(
      () => window.historySpeedProbe.elapsed !== null,
      undefined,
      { timeout: 1200 },
    );
    return page.evaluate(() => Math.round(window.historySpeedProbe.elapsed));
  };
  await qa(
    "listDelay=2500&directDelay=0&groupDelay=0&directStatus=200&groupStatus=200&directCount=100&groupCount=100",
  );
  await page.goto(direct);
  const coldStart = Date.now();
  await page.reload();
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".direct-chat-room [data-message-id]")
        .length === 20,
    undefined,
    { timeout: 1800 },
  );
  const firstPaintMs = Date.now() - coldStart;
  check(
    firstPaintMs < 1800,
    "direct first screen does not wait for a 2.5-second group-list response",
  );
  check(
    (await directRows()) === 20,
    "cold direct history renders only twenty messages",
  );
  await page.click(".direct-chat-room .load-earlier");
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".direct-chat-room [data-message-id]")
        .length === 70,
  );
  check(
    true,
    "older direct messages load by explicit backward cursor in fifty-message pages",
  );
  await page.waitForSelector('[data-conversation-kind="group"]', {
    timeout: 5000,
  });
  await qa("listDelay=0");
  await toGroup();
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".issue-group-room [data-group-seq]").length ===
      20,
  );
  check(
    (await groupRows()) === 20,
    "cold group history renders only twenty messages",
  );
  await page.click(".issue-group-room .load-more");
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".issue-group-room [data-group-seq]").length ===
      70,
  );
  check(true, "older group messages load only on the older-history action");
  await qa("directDelay=2000&groupDelay=2000");
  const directRevisitMs = await timedNavigation(
    '.conversation[data-conversation-kind="direct"]',
    ".direct-chat-room [data-message-id]",
    70,
  );
  check(
    directRevisitMs < 1000,
    "direct revisit immediately shows the saved window while its network read is delayed",
  );
  check(
    await page.evaluate(() =>
      document
        .querySelector(".direct-chat-room")
        .textContent.includes("正在核对最新消息"),
    ),
    "cached direct history is labeled as being revalidated",
  );
  const groupRevisitMs = await timedNavigation(
    '[data-conversation-kind="group"]',
    ".issue-group-room [data-group-seq]",
    70,
  );
  check(
    groupRevisitMs < 1000,
    "group revisit immediately shows its saved window while its network read is delayed",
  );
  check(
    await page.evaluate(() =>
      document
        .querySelector(".issue-group-room")
        .textContent.includes("正在核对最新消息"),
    ),
    "cached group history is labeled as being revalidated",
  );
  await qa("directDelay=0&groupDelay=0&directCount=150&groupCount=150");
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".issue-group-room [data-group-seq]").length ===
      120,
    undefined,
    { timeout: 7000 },
  );
  check(
    await page.evaluate(() => {
      const seq = [...document.querySelectorAll("[data-group-seq]")].map(
        (e) => +e.dataset.groupSeq,
      );
      return seq.length === 120 && seq.every((n, i) => n === i + 31);
    }),
    "group offline tail fills all missing middle records without resetting the older cursor",
  );
  await toDirect();
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".direct-chat-room [data-message-id]")
        .length === 120,
    undefined,
    { timeout: 7000 },
  );
  check(
    await page.evaluate(() => {
      const ids = [
        ...document.querySelectorAll(".direct-chat-room [data-message-id]"),
      ].map((e) => Number(e.dataset.messageId.split("-").at(-1)));
      return ids.length === 120 && ids.every((n, i) => n === i + 31);
    }),
    "direct backward catch-up fills a missed twenty-message window without gaps or duplicates",
  );
  await page.click(".direct-chat-room .load-earlier");
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".direct-chat-room [data-message-id]")
        .length === 150,
  );
  check(
    true,
    "older direct pagination remains correct after returning to a cached conversation",
  );
  await qa("directStatus=403");
  await page.waitForFunction(
    () =>
      !document.querySelector(".direct-chat-room [data-message-id]") &&
      document.querySelector(".history-read-error"),
    undefined,
    { timeout: 7000 },
  );
  check(
    (await directRows()) === 0,
    "direct access revocation clears both visible history and its reusable snapshot",
  );
  await qa("directStatus=200&directDelay=1500");
  await toGroup();
  await toDirect();
  check(
    (await directRows()) === 0,
    "returning after revocation cannot resurrect a removed direct snapshot",
  );
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".direct-chat-room [data-message-id]")
        .length === 20,
    undefined,
    { timeout: 4000 },
  );
  await toGroup();
  await qa("groupStatus=403");
  await page.waitForFunction(
    () =>
      !document.querySelector(".issue-group-room [data-group-seq]") &&
      document.querySelector(
        '.issue-group-room .connection-banner[role="alert"]',
      ),
    undefined,
    { timeout: 7000 },
  );
  check(
    (await groupRows()) === 0,
    "group access revocation clears cached records instead of leaving stale messages",
  );
  await qa("groupStatus=200&groupDelay=1500");
  await toDirect();
  await toGroup();
  check(
    (await groupRows()) === 0,
    "returning after revocation cannot resurrect a removed group snapshot",
  );
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".issue-group-room [data-group-seq]").length ===
      20,
    undefined,
    { timeout: 4000 },
  );
  const reads = (await qa("")).reads;
  check(
    reads
      .filter((r) => r.kind === "direct")
      .every((r) => {
        const p = new URL(r.path, "http://fixture").searchParams;
        return (
          p.get("limit") === "20" ||
          (p.get("limit") === "50" && p.has("before_id"))
        );
      }),
    "direct reads use bounded initial pages and explicit gap or older cursors",
  );
  check(
    reads
      .filter((r) => r.kind === "group")
      .every((r) =>
        new URL(r.path, "http://fixture").searchParams.has("limit"),
      ),
    "group reads stay paginated with bounded limits",
  );
  const result = {
    checks,
    firstPaintMs,
    directRevisitMs,
    groupRevisitMs,
    independentQA: false,
    method:
      "isolated author browser self-check; latency is local fixture behavior",
  };
  await (
    await import("node:fs/promises")
  ).writeFile(output, JSON.stringify(result, null, 2) + "\n");
  return result;
}
