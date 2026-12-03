// Isolated fixture: node scripts/browser/mobile-fixture-server.mjs --sync-media
export async function verifyChatSyncMedia({ page, output }) {
  const checks = [];
  const check = (ok, name) => {
    if (!ok) throw Error(name);
    checks.push(name);
    console.log("PASS", name);
  };
  const qa = async (query) =>
    JSON.parse((await page.fetch("/__qa/history-speed?" + query)).body);
  const imageID = "66666666-6666-4666-8666-666666666661";
  const binary = async () =>
    (await qa("")).reads.filter(
      (r) => r.path === `/api/attachments/${imageID}/download`,
    ).length;
  const groupReads = async () =>
    (await qa("")).reads.filter((r) => r.kind === "group");
  const imageReady = () =>
    page.waitForFunction(() => {
      const img = document.querySelector(".image-attachment img");
      return img?.complete && img.naturalWidth > 0;
    });
  const direct = () =>
    page.click('.conversation[data-conversation-kind="direct"]');
  const group = () => page.click('[data-conversation-kind="group"]');
  const close = () => page.click('button[aria-label="关闭弹窗"]');
  const rows = () =>
    page.evaluate(
      () =>
        document.querySelectorAll(".issue-group-room [data-group-seq]").length,
    );
  await qa("groupDelay=0&groupStatus=200&attachmentStatus=200");
  await page.goto(
    "http://127.0.0.1:4484/#/chat/groups/44444444-4444-4444-8444-444444444444",
  );
  await page.reload();
  await imageReady();
  const initial = await binary();
  check(initial > 0, "cold group thumbnail downloads and decodes");
  await page.click('button[aria-label="预览preview.png"]');
  await page.waitForFunction(() => {
    const i = document.querySelector(".file-preview-image");
    return i?.complete && i.naturalWidth > 0;
  });
  check(
    (await binary()) === initial,
    "opening full image reuses downloaded bytes",
  );
  check(
    (await qa("")).reads.some((r) => r.path === `/api/attachments/${imageID}`),
    "cached reuse checks current attachment access",
  );
  await close();
  await direct();
  await imageReady();
  check(
    (await binary()) === initial,
    "direct chat reuses the same authorized attachment without another download",
  );
  await group();
  await imageReady();
  check(
    (await binary()) === initial,
    "returning to group reuses attachment bytes",
  );
  await qa("attachmentStatus=403");
  await page.click('button[aria-label="预览preview.png"]');
  await page.waitForSelector('dialog [role="alert"]');
  check(
    await page.evaluate(
      () =>
        !document.querySelector(".image-attachment img") &&
        !document.querySelector(".file-preview-image"),
    ),
    "revoked attachment clears both modal and existing thumbnail",
  );
  await close();
  await qa("attachmentStatus=200");
  await direct();
  await imageReady();
  check(
    (await binary()) === initial + 1,
    "revoked bytes cannot reappear from cache after access is restored",
  );
  await group();
  await imageReady();
  const kept = await rows();
  await qa("groupStatus=502");
  await page.waitForSelector(
    '.issue-group-room .connection-banner[role="alert"]',
  );
  check(
    (await rows()) === kept,
    "transient sync failure keeps the readable conversation",
  );
  const failed = (await groupReads()).at(-1);
  await page.waitForFunction((at) => Date.now() - at >= 4000, failed.at, {
    timeout: 5000,
  });
  check(
    (await groupReads()).at(-1).at === failed.at,
    "failed group synchronization backs off rather than retrying every 2.5 seconds",
  );
  const before = (await groupReads()).length;
  await page.click('.issue-group-room .connection-banner[role="alert"] button');
  await page.waitForFunction(
    async (n) =>
      (await (await fetch("/__qa/history-speed")).json()).reads.filter(
        (r) => r.kind === "group",
      ).length > n,
    before,
  );
  check(true, "manual retry bypasses the automatic backoff");
  await qa("groupStatus=200");
  await page.click('.issue-group-room .connection-banner[role="alert"] button');
  await page.waitForFunction(
    () =>
      !document.querySelector(
        '.issue-group-room .connection-banner[role="alert"]',
      ),
  );
  check(
    (await rows()) === kept,
    "successful retry recovers without duplicating history",
  );
  await qa("groupDelay=16000");
  await direct();
  await group();
  await page.waitForFunction(() =>
    document
      .querySelector(".issue-group-room")
      ?.textContent.includes("正在核对最新消息"),
  );
  check(
    (await rows()) === kept,
    "cached history remains visible during a slow permission check",
  );
  await page.waitForFunction(
    () =>
      !document
        .querySelector(".issue-group-room")
        ?.textContent.includes("正在核对最新消息") &&
      !document.querySelector(
        '.issue-group-room .connection-banner[role="alert"]',
      ),
    undefined,
    { timeout: 22000 },
  );
  check(
    (await rows()) === kept,
    "a sixteen-second read finishes successfully instead of hitting the old fifteen-second deadline",
  );
  await qa("groupDelay=0");
  await direct();
  await qa("groupDelay=16000");
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = (...args) => {
      if (String(args[0]).includes("/conversation?"))
        window.fixtureGroupSignal = args[1]?.signal;
      return original(...args);
    };
  });
  await group();
  await page.waitForFunction(() => !!window.fixtureGroupSignal);
  await direct();
  check(
    await page.evaluate(() => window.fixtureGroupSignal.aborted),
    "leaving a group aborts its pending history read",
  );
  await qa("groupDelay=0");
  await group();
  await page.waitForFunction(
    () =>
      !document
        .querySelector(".issue-group-room")
        ?.textContent.includes("正在核对最新消息"),
  );
  check(
    (await rows()) === kept,
    "return navigation starts a fresh read instead of inheriting a cancelled request",
  );
  const count = await binary();
  await page.reload();
  await imageReady();
  check(
    (await binary()) === count + 1,
    "a new page lifetime fetches fresh bytes instead of keeping a cross-login disk cache",
  );
  const result = {
    checks,
    automatedFixture: true,
    independentQA: false,
    slowReadMs: 16000,
  };
  await (
    await import("node:fs/promises")
  ).writeFile(output, JSON.stringify(result, null, 2) + "\n");
  return result;
}
