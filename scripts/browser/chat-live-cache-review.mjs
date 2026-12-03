import assert from "node:assert/strict";
const D = "33333333-3333-4333-8333-333333333334",
  G = "44444444-4444-4444-8444-444444444445";
const owner = JSON.stringify([
  "handoff-fixture",
  "qa-user",
  "11111111-1111-4111-8111-111111111111",
]);
export async function reviewChatLiveCache(page) {
  const checks = [],
    timings = {};
  const check = (name, value) => {
    assert.ok(value, name);
    checks.push(name);
  };
  const qa = async (q = "") =>
    JSON.parse((await page.fetch("/__qa/chat-prefetch?" + q)).body);
  const has = async (marker, group = false) =>
    page.evaluate(
      ({ marker, group }) =>
        [
          ...document.querySelectorAll(
            `${group ? ".issue-group-room" : ".direct-chat-room"} [data-message-id]`,
          ),
        ].some((n) => n.textContent.includes(marker)),
      { marker, group },
    );
  const waitBody = async (marker, group = false) =>
    page.waitForFunction(
      ({ marker, group }) =>
        [
          ...document.querySelectorAll(
            `${group ? ".issue-group-room" : ".direct-chat-room"} [data-message-id]`,
          ),
        ].some((n) => n.textContent.includes(marker)),
      { marker, group },
      { timeout: 1500 },
    );
  const arm = async (marker, group = false) =>
    page.evaluate(
      ({ marker, group }) => {
        window.__bodyTiming = {};
        document.addEventListener(
          "click",
          () => (window.__bodyTiming.start = performance.now()),
          { once: true, capture: true },
        );
        window.__bodyObserver?.disconnect();
        window.__bodyObserver = new MutationObserver(() => {
          if (
            window.__bodyTiming.start &&
            !window.__bodyTiming.elapsed &&
            [
              ...document.querySelectorAll(
                `${group ? ".issue-group-room" : ".direct-chat-room"} [data-message-id]`,
              ),
            ].some((n) => n.textContent.includes(marker))
          )
            window.__bodyTiming.elapsed =
              performance.now() - window.__bodyTiming.start;
        });
        window.__bodyObserver.observe(document.body, {
          childList: true,
          subtree: true,
        });
      },
      { marker, group },
    );
  await page.goto(
    "http://127.0.0.1:4485/__qa/chat-prefetch?reset=1&delay=40&running=0&automation=1",
  );
  await page.evaluate(
    (key) =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open("acs-chat-history", 1);
        r.onsuccess = () => {
          const db = r.result,
            tx = db.transaction("previews", "readwrite");
          tx.objectStore("previews").delete(key);
          tx.oncomplete = () => {
            db.close();
            resolve(true);
          };
          tx.onerror = () => reject(tx.error);
        };
        r.onerror = () => reject(r.error);
      }),
    owner,
  );
  await page.fetch("/__qa/navigation?count=80");
  await page.goto("http://127.0.0.1:4485/#/agents");
  await page.waitForFunction(
    async (owner) =>
      new Promise((resolve) => {
        const r = indexedDB.open("acs-chat-history", 1);
        r.onsuccess = () => {
          const db = r.result,
            tx = db.transaction("previews"),
            q = tx.objectStore("previews").get(owner);
          q.onsuccess = () => {
            const c = q.result ? JSON.parse(q.result.value).caches : {};
            resolve(c.direct?.length === 3 && c.group?.length === 2);
          };
          tx.oncomplete = () => db.close();
        };
      }),
    owner,
    { timeout: 5000 },
  );
  check("all unopened rooms prefetched while outside Chat", true);
  await qa(`hold=${D}:tail&live=${D}`);
  await page.waitForFunction(
    async (owner) =>
      new Promise((resolve) => {
        const r = indexedDB.open("acs-chat-history", 1);
        r.onsuccess = () => {
          const db = r.result,
            tx = db.transaction("previews"),
            q = tx.objectStore("previews").get(owner);
          q.onsuccess = () =>
            resolve(q.result?.value.includes("native live body 1"));
          tx.oncomplete = () => db.close();
        };
      }),
    owner,
    { timeout: 2000 },
  );
  check("full native body persisted before opening its conversation", true);
  await page.click('loc=role:button[name="Chat"]');
  await page.waitForSelector('.chat-sidebar button:has-text("预加载私聊 2")');
  await arm("native live body 1");
  await page.click('.chat-sidebar button:has-text("预加载私聊 2")');
  await waitBody("native live body 1");
  timings.directOpen = await page.evaluate(() => window.__bodyTiming.elapsed);
  check(
    "opening direct chat renders pushed content before held REST finishes",
    await has("native live body 1"),
  );
  check(
    "cached direct open is below one second",
    timings.directOpen > 0 && timings.directOpen < 1000,
  );
  await arm("native live body 2");
  await page.evaluate(() => (window.__bodyTiming.start = performance.now()));
  await qa(`live=${D}`);
  await waitBody("native live body 2");
  timings.liveUpdate = await page.evaluate(() => window.__bodyTiming.elapsed);
  check(
    "active conversation renders new native body without waiting for REST",
    timings.liveUpdate < 1000,
  );
  await page.click('.chat-sidebar button:has-text("预加载私聊 3")');
  await arm("native live body 2");
  await page.click('.chat-sidebar button:has-text("预加载私聊 2")');
  await waitBody("native live body 2");
  timings.directReopen = await page.evaluate(() => window.__bodyTiming.elapsed);
  check(
    "switching away and back keeps the latest body",
    timings.directReopen < 1000,
  );
  await page.reload();
  await waitBody("native live body 2");
  check(
    "reload restores pending live messages from IndexedDB despite held history",
    true,
  );
  check(
    "held REST has not supplied any of the new bodies",
    (await qa()).reads.some((r) => r.id === D && !r.ended),
  );
  await qa(`hold=${G}:tail`);
  await arm("authorized automation preview body", true);
  await page.click('.chat-sidebar button:has-text("预加载群聊 2")');
  await waitBody("authorized automation preview body", true);
  timings.groupOpen = await page.evaluate(() => window.__bodyTiming.elapsed);
  check(
    "cached automation group body renders before fresh authorization response",
    timings.groupOpen < 1000,
  );
  await page.reload();
  await waitBody("authorized automation preview body", true);
  check(
    "reload retains previously visible automation text without a current-generation proof",
    true,
  );
  check(
    "cached preview does not unlock group mutation controls",
    await page.evaluate(() => {
      const send = document.querySelector(
        ".issue-group-room .composer-footer button",
      );
      return !!send && send.disabled;
    }),
  );
  await qa(`automationAllowed=0&release=${G}:tail`);
  await page.waitForFunction(
    () =>
      ![
        ...document.querySelectorAll(".issue-group-room [data-message-id]"),
      ].some((n) =>
        n.textContent.includes("authorized automation preview body"),
      ),
    undefined,
    { timeout: 2000 },
  );
  check(
    "fresh access revocation immediately hides cached automation text",
    true,
  );
  await page.click('.chat-sidebar button:has-text("预加载私聊 3")');
  await page.click('.chat-sidebar button:has-text("预加载群聊 2")');
  check(
    "revoked text does not reappear on reopening",
    !(await has("authorized automation preview body", true)),
  );
  await qa(`release=${D}:tail`);
  return { checks, timings, independentQA: false, fixtureOnly: true };
}
