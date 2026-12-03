// Built app + chat-navigation-fixture.mjs. Invoke through ego-browser nodejs;
// use one TaskSpace, with no other fixture tabs during timing measurements.
import assert from "node:assert/strict";
const direct = "/#/chat/direct/33333333-3333-4333-8333-333333333333";
const group = "/#/chat/groups/44444444-4444-4444-8444-444444444444";
const paintObserver = `window.__chatPaint={};document.addEventListener('DOMContentLoaded',()=>{
 const observer=new MutationObserver(()=>{if(document.querySelector('[data-message-id]')) {
  window.__chatPaint={ms:performance.now(),count:document.querySelectorAll('[data-message-id]').length};observer.disconnect();
 }});observer.observe(document.body,{childList:true,subtree:true});
});`;
export async function reviewChatDisk(task, initialPage) {
  let page = initialPage;
  const origin = new URL(await page.url()).origin;
  const checks = [],
    timings = {};
  const config = async (params) => {
    const response = await page.fetch(
      `/__qa/chat-navigation?${new URLSearchParams(params)}`,
    );
    assert.equal(response.status, 200);
  };
  const check = (name, condition) => {
    assert.ok(condition, name);
    checks.push(name);
  };
  const count = () =>
    page.evaluate(() => document.querySelectorAll("[data-message-id]").length);
  const persisted = () =>
    page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const r = indexedDB.open("acs-chat-history", 1);
          r.onerror = () => reject(r.error);
          r.onsuccess = () => {
            const db = r.result,
              tx = db.transaction("previews");
            const q = tx
              .objectStore("previews")
              .get(
                JSON.stringify([
                  "navigation-fixture",
                  "qa-user",
                  "11111111-1111-4111-8111-111111111111",
                ]),
              );
            q.onsuccess = () =>
              resolve(q.result ? JSON.parse(q.result.value).caches : {});
            tx.oncomplete = () => db.close();
          };
        }),
    );
  await config({
    delay: "0",
    bootDelay: "0",
    directStatus: "200",
    groupStatus: "200",
  });
  await page.goto(origin + direct);
  await page.waitForFunction(
    () => document.querySelectorAll("[data-message-id]").length >= 20,
    undefined,
    { timeout: 5000 },
  );
  await page.click('[data-conversation-kind="group"]');
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".issue-group-room [data-message-id]").length >=
      20,
    undefined,
    { timeout: 5000 },
  );
  const saved = await persisted();
  check(
    "IndexedDB contains both direct and group snapshots",
    saved.direct?.length === 1 && saved.group?.length === 1,
  );
  check(
    "Display shell is persisted without capabilities",
    saved.shell?.length === 1 &&
      !JSON.stringify(saved.shell).includes("capabilities"),
  );
  await config({ delay: "10000", bootDelay: "10000" });
  for (const kind of ["direct", "group"]) {
    await page.evaluate((kind) => {
      window.__switch = {};
      document.addEventListener(
        "click",
        () => {
          window.__switch.start = performance.now();
        },
        { once: true, capture: true },
      );
      const observer = new MutationObserver(() => {
        const room =
          kind === "group"
            ? document.querySelector(".issue-group-room")
            : document.querySelector('[aria-label="Send message"]');
        if (
          window.__switch.start &&
          room &&
          document.querySelector("[data-message-id]")
        ) {
          window.__switch.ms = performance.now() - window.__switch.start;
          observer.disconnect();
        }
      });
      observer.observe(document.body, { subtree: true, childList: true });
    }, kind);
    await page.click(`[data-conversation-kind="${kind}"]`);
    await page.waitForFunction(
      () => Number.isFinite(window.__switch?.ms),
      undefined,
      { timeout: 1500 },
    );
    timings[kind + "Switch"] = await page.evaluate(() => window.__switch.ms);
    check(
      kind + " cached switch under one second with 10s network delay",
      timings[kind + "Switch"] < 1000 && (await count()) >= 20,
    );
  }
  for (const [name, path] of [
    ["groupReload", group],
    ["directReload", direct],
  ]) {
    if (name === "directReload")
      await page.click('[data-conversation-kind="direct"]');
    await page.cdp("Page.addScriptToEvaluateOnNewDocument", {
      source: paintObserver,
    });
    await page.reload();
    await page.waitForFunction(
      () => window.__chatPaint?.count >= 20,
      undefined,
      { timeout: 1500 },
    );
    timings[name] = await page.evaluate(() => window.__chatPaint.ms);
    check(
      name + " under one second before slow bootstrap/history complete",
      timings[name] < 1000,
    );
  }
  await config({ generation: "disk-review-new-login" });
  const fresh = await task.newPage();
  await page.close();
  page = fresh;
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", {
    source: paintObserver,
  });
  await page.goto(origin + group);
  await page.waitForFunction(() => window.__chatPaint?.count >= 20, undefined, {
    timeout: 1500,
  });
  timings.closedTabNewLogin = await page.evaluate(() => window.__chatPaint.ms);
  check(
    "new tab and login generation restore real IndexedDB rows under one second",
    timings.closedTabNewLogin < 1000,
  );
  check(
    "new tab has no sessionStorage history",
    await page.evaluate(
      () => sessionStorage.getItem("acs-chat-preview:v1") === null,
    ),
  );
  await config({ startupDelay: "400" });
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", {
    source: paintObserver,
  });
  await page.reload();
  await page.waitForFunction(() => window.__chatPaint?.count >= 20, undefined, {
    timeout: 1500,
  });
  timings.parallelStartup = await page.evaluate(() => window.__chatPaint.ms);
  check(
    "parallel account/scope checks avoid two serial 400ms waits",
    timings.parallelStartup < 850,
  );
  await config({ startupDelay: "0", sessionGeneration: "mismatched-login" });
  await page.reload();
  await page.waitForSelector('.app-loading[role="alert"]');
  check(
    "mismatched login generations never mount cached messages",
    (await count()) === 0,
  );
  await config({ sessionGeneration: "" });
  await config({
    delay: "0",
    bootDelay: "0",
    directStatus: "503",
    groupStatus: "503",
  });
  await page.reload();
  await page.waitForFunction(
    () => document.body.innerText.includes("隔离同步失败"),
    undefined,
    { timeout: 5000 },
  );
  check("503 preserves cached group content", (await count()) >= 20);
  await config({ groupStatus: "403" });
  await page.reload();
  await page.waitForFunction(
    () =>
      document.body.innerText.includes("隔离同步失败") &&
      !document.querySelector("[data-message-id]"),
    undefined,
    { timeout: 5000 },
  );
  check("403 removes group content from screen", (await count()) === 0);
  check(
    "403 purges the persisted group snapshot",
    (await persisted()).group?.length === 0,
  );
  await config({ directStatus: "403" });
  await page.click('[data-conversation-kind="direct"]');
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="Send message"]') &&
      document.body.innerText.includes("隔离同步失败") &&
      !document.querySelector("[data-message-id]"),
    undefined,
    { timeout: 5000 },
  );
  check("403 removes direct content from screen", (await count()) === 0);
  check(
    "403 purges persisted direct snapshot",
    (await persisted()).direct?.length === 0,
  );
  await config({ directStatus: "200", groupStatus: "200" });
  return {
    page,
    evidence: {
      synthetic: true,
      independentQA: false,
      delayMs: 10000,
      timings,
      checks,
    },
  };
}
