import assert from "node:assert/strict";
const S2 = "33333333-3333-4333-8333-333333333334",
  G2 = "44444444-4444-4444-8444-444444444445";
const disk = () =>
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
            "prefetch-fixture",
            "qa-user",
            "11111111-1111-4111-8111-111111111111",
          ]),
        );
      q.onsuccess = () =>
        resolve(q.result ? JSON.parse(q.result.value).caches : {});
      q.onerror = () => reject(q.error);
      tx.oncomplete = () => db.close();
    };
  });
async function observeOpen(page, marker) {
  await page.evaluate((marker) => {
    window.__prefetchPaint = {};
    window.addEventListener(
      "hashchange",
      () => {
        window.__prefetchPaint.start = performance.now();
      },
      { once: true },
    );
    const observer = new MutationObserver(() => {
      const rows = [...document.querySelectorAll("[data-message-id]")];
      const row = rows.find((n) => n.textContent.includes(marker));
      if (row && window.__prefetchPaint.start) {
        window.__prefetchPaint.ms =
          performance.now() - window.__prefetchPaint.start;
        window.__prefetchPaint.text = row.textContent;
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }, marker);
}
export async function reviewChatPrefetch(page) {
  const checks = [],
    timings = {};
  const check = (name, value) => {
    assert.ok(value, name);
    checks.push(name);
  };
  const qa = async (q = "") =>
    JSON.parse((await page.fetch("/__qa/chat-prefetch?" + q)).body);
  // Remove only this synthetic fixture namespace, after unmounting the app.
  await page.goto("http://127.0.0.1:4485/__qa/chat-prefetch?delay=200&reset=1");
  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open("acs-chat-history", 1);
        r.onsuccess = () => {
          const db = r.result,
            tx = db.transaction("previews", "readwrite");
          tx.objectStore("previews").delete(
            JSON.stringify([
              "prefetch-fixture",
              "qa-user",
              "11111111-1111-4111-8111-111111111111",
            ]),
          );
          tx.oncomplete = () => {
            db.close();
            resolve(true);
          };
          tx.onerror = () => reject(tx.error);
        };
        r.onerror = () => reject(r.error);
      }),
  );
  await page.goto("http://127.0.0.1:4485/#/agents");
  await page.waitForFunction(
    async () => {
      const r = await new Promise((resolve) => {
        const req = indexedDB.open("acs-chat-history", 1);
        req.onsuccess = () => {
          const db = req.result,
            tx = db.transaction("previews");
          const q = tx
            .objectStore("previews")
            .get(
              JSON.stringify([
                "prefetch-fixture",
                "qa-user",
                "11111111-1111-4111-8111-111111111111",
              ]),
            );
          q.onsuccess = () =>
            resolve(q.result ? JSON.parse(q.result.value).caches : {});
          tx.oncomplete = () => db.close();
        };
      });
      return r.direct?.length === 3 && r.group?.length === 2;
    },
    undefined,
    { timeout: 5000 },
  );
  check(
    "history prefetch occurs outside Chat without opening any conversation",
    await page.evaluate(
      () =>
        location.hash === "#/agents" &&
        !document.querySelector("[data-message-id]"),
    ),
  );
  let snapshot = await page.evaluate(disk),
    state = await qa();
  check(
    "three unopened private chats have persisted latest pages",
    snapshot.direct.length === 3 &&
      snapshot.direct.every(([, r]) => r.value.messages.length === 20),
  );
  check(
    "two unopened groups have persisted latest pages",
    snapshot.group.length === 2 &&
      snapshot.group.every(([, r]) => r.value.messages.length === 20),
  );
  check(
    "background prefetch never marks unread conversations as read",
    state.reads.every((r) => r.method === "GET"),
  );
  check(
    "history prefetch concurrency is bounded to two",
    state.maxActive === 2,
  );
  const before = state.reads.length;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  // A control response round trip after list completion observes the event result.
  await page.waitForFunction(
    () =>
      performance
        .getEntriesByType("resource")
        .filter((r) => r.name.endsWith("/app/groups")).length >= 2,
    undefined,
    { timeout: 3000 },
  );
  state = await qa();
  check(
    "unchanged list refresh does not redownload fresh history",
    state.reads.length === before,
  );
  await qa("delay=10000");
  await observeOpen(page, `prefetch-${S2}-v1`);
  await page.goto(`http://127.0.0.1:4485/#/chat/direct/${S2}`);
  await page.waitForFunction(
    () =>
      window.__prefetchPaint?.text?.includes(
        "prefetch-33333333-3333-4333-8333-333333333334-v1",
      ),
    undefined,
    { timeout: 1500 },
  );
  timings.unopenedDirect = await page.evaluate(() => window.__prefetchPaint.ms);
  check(
    "first open of an automatically prefetched direct chat renders within one second under 10s delay",
    timings.unopenedDirect < 1000,
  );
  await qa("delay=0");
  await page.goto("http://127.0.0.1:4485/#/agents");
  await qa("bump=" + G2);
  await page.waitForFunction(
    async () => {
      const r = await new Promise((resolve) => {
        const req = indexedDB.open("acs-chat-history", 1);
        req.onsuccess = () => {
          const db = req.result,
            tx = db.transaction("previews"),
            q = tx
              .objectStore("previews")
              .get(
                JSON.stringify([
                  "prefetch-fixture",
                  "qa-user",
                  "11111111-1111-4111-8111-111111111111",
                ]),
              );
          q.onsuccess = () =>
            resolve(q.result ? JSON.parse(q.result.value).caches : {});
          tx.oncomplete = () => db.close();
        };
      });
      return r.group?.some(([, row]) =>
        row.value.messages.some((m) =>
          m.content.includes(
            "prefetch-44444444-4444-4444-8444-444444444445-v2",
          ),
        ),
      );
    },
    undefined,
    { timeout: 5000 },
  );
  check(
    "new messages update an unopened group in background while viewing Agents",
    await page.evaluate(() => location.hash === "#/agents"),
  );
  await qa("delay=10000");
  await observeOpen(page, `prefetch-${G2}-v2`);
  await page.goto(`http://127.0.0.1:4485/#/chat/groups/${G2}`);
  await page.waitForFunction(
    () =>
      window.__prefetchPaint?.text?.includes(
        "prefetch-44444444-4444-4444-8444-444444444445-v2",
      ),
    undefined,
    { timeout: 1500 },
  );
  timings.unopenedGroup = await page.evaluate(() => window.__prefetchPaint.ms);
  check(
    "first open of the automatically updated group shows the new message within one second under 10s delay",
    timings.unopenedGroup < 1000,
  );
  await qa("delay=0");
  return {
    synthetic: true,
    independentQA: false,
    checks,
    timings,
    historyDelay: 10000,
  };
}
