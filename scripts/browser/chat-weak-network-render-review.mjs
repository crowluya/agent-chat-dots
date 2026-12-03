export async function reviewWeakNetworkRender(p) {
  try {
    await p.cdp("Profiler.stopPreciseCoverage");
    await p.cdp("Profiler.disable");
  } catch {}
  await p.goto("http://127.0.0.1:4488/__qa/weak-network?reset=1");
  await p.evaluate(async () => {
    const owner = JSON.stringify([
      "handoff-fixture",
      "qa-user",
      "11111111-1111-4111-8111-111111111111",
    ]);
    await new Promise((resolve, reject) => {
      const r = indexedDB.open("acs-chat-history", 1);
      r.onsuccess = () => {
        const db = r.result,
          tx = db.transaction("previews", "readwrite");
        tx.objectStore("previews").delete(owner);
        tx.oncomplete = () => {
          db.close();
          resolve(true);
        };
        tx.onerror = () => reject(tx.error);
      };
      r.onerror = () => reject(r.error);
    });
    for (const k of Object.keys(sessionStorage))
      if (
        k.includes('"handoff-fixture"') &&
        k.includes('"qa-user"') &&
        k.includes('"11111111-1111-4111-8111-111111111111"')
      )
        sessionStorage.removeItem(k);
  });
  await p.fetch("/__qa/navigation?count=260");
  await p.goto("http://127.0.0.1:4488/#/chat");
  await p.waitForSelector(".chat-sidebar");
  await p.fetch("/__qa/navigation?count=260");
  await p.click('.chat-sidebar button:has-text("预加载私聊 2")');
  await p.waitForSelector(".direct-chat-room [data-message-id]");
  await p.waitForFunction(
    () =>
      document.querySelector(
        '.direct-chat-room [data-message-id="99000000-0000-4000-8000-000000000260"]',
      ),
    undefined,
    { timeout: 6000 },
  );
  for (let i = 0; i < 5; i++) {
    const before = await p.evaluate(
      () =>
        document.querySelectorAll(".direct-chat-room [data-message-id]").length,
    );
    if (before >= 260) break;
    await p.waitForSelector(
      '.direct-chat-room button:not([disabled]):has-text("Load earlier messages")',
    );
    await p.click('.direct-chat-room button:has-text("Load earlier messages")');
    await p.waitForFunction(
      (n) =>
        document.querySelectorAll(".direct-chat-room [data-message-id]")
          .length > n,
      before,
      { timeout: 5000 },
    );
    await p.waitForFunction(
      () =>
        ![...document.querySelectorAll(".direct-chat-room button")].some(
          (b) => b.disabled && /Loading/.test(b.textContent),
        ),
      undefined,
      { timeout: 5000 },
    );
  }
  await p.cdp("Performance.enable");
  const metrics = async () =>
    Object.fromEntries(
      (await p.cdp("Performance.getMetrics")).metrics.map((m) => [
        m.name,
        m.value,
      ]),
    );
  await p.click(".direct-chat-room .group-rich-editor");
  const trials = [];
  for (let round = 0; round < 3; round++) {
    const before = await metrics();
    for (let n = 0; n < 8; n++) {
      await p.keyboard.type("x");
      await p.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
    }
    const after = await metrics();
    trials.push(
      Object.fromEntries(
        [
          "ScriptDuration",
          "TaskDuration",
          "LayoutDuration",
          "RecalcStyleDuration",
        ].map((name) => [name, (after[name] - before[name]) * 1000]),
      ),
    );
  }
  const rows = await p.evaluate(
    () =>
      document.querySelectorAll(".direct-chat-room [data-message-id]").length,
  );
  const result = {
    rows,
    inputsPerTrial: 8,
    cpuSlowdown: 1,
    trials,
    metric:
      "Chrome Performance CPU durations; excludes network wait and frame cadence",
    fixtureOnly: true,
  };
  const scriptURL = await p.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .map((r) => r.name)
      .find((url) => /\/assets\/live-[^/]+\.js$/.test(url)),
  );
  if (!scriptURL) throw Error("Missing built Chat script");
  const source = (await p.fetch(scriptURL)).body;
  const marker = {
    file: new URL(scriptURL).pathname.split("/").at(-1),
    offset: source.indexOf('"rich-message",children:['),
  };
  if (marker.offset < 0) throw Error("Missing MessageText marker");
  await p.cdp("Profiler.enable");
  await p.cdp("Profiler.startPreciseCoverage", {
    callCount: true,
    detailed: true,
  });
  for (let i = 0; i < 4; i++) {
    await p.keyboard.type("z");
    await p.evaluate(() => new Promise((r) => setTimeout(r, 0)));
  }
  const select = (coverage) => {
    const script = coverage.result.find((s) =>
      s.url.endsWith("/" + marker.file),
    );
    if (!script) throw Error("Missing live-script coverage");
    const matches = script.functions
      .filter(
        (f) =>
          f.ranges[0].startOffset <= marker.offset &&
          f.ranges[0].endOffset > marker.offset,
      )
      .sort(
        (a, b) =>
          a.ranges[0].endOffset -
          a.ranges[0].startOffset -
          (b.ranges[0].endOffset - b.ranges[0].startOffset),
      );
    if (!matches.length) return { count: 0, recorded: false };
    return { functionName: matches[0].functionName, ...matches[0].ranges[0] };
  };
  result.unchangedMessageBody = select(
    await p.cdp("Profiler.takePreciseCoverage"),
  );
  if (result.unchangedMessageBody.count !== 0)
    throw Error("Unchanged message body re-executed during draft input");
  await p.fetch(
    "/__qa/chat-prefetch?live=33333333-3333-4333-8333-333333333334",
  );
  await p.waitForFunction(
    () =>
      document
        .querySelector(".direct-chat-room")
        ?.textContent.includes("native live body"),
    undefined,
    { timeout: 1500 },
  );
  result.updatedMessageBody = select(
    await p.cdp("Profiler.takePreciseCoverage"),
  );
  if (result.updatedMessageBody.count < 1)
    throw Error("Changed message body did not render");
  await p.cdp("Profiler.stopPreciseCoverage");
  await p.cdp("Profiler.disable");
  return result;
}
