import assert from "node:assert/strict";
const D = "33333333-3333-4333-8333-333333333334",
  D3 = "33333333-3333-4333-8333-333333333335",
  G = "44444444-4444-4444-8444-444444444445";
const key = JSON.stringify([
  "handoff-fixture",
  "qa-user",
  "11111111-1111-4111-8111-111111111111",
]);
async function observe(page, marker, group = false) {
  await page.evaluate(
    ({ marker, group }) => {
      window.__handoff = {};
      document.addEventListener(
        "click",
        () => {
          window.__handoff.start = performance.now();
        },
        { once: true, capture: true },
      );
      const obs = new MutationObserver(() => {
        if (!window.__handoff.start) return;
        const root = document.querySelector(
          group ? ".issue-group-room" : ".chat-main:not(.issue-group-room)",
        );
        if (!root) return;
        if (
          root.textContent.includes(
            "handoff live execution already received",
          ) &&
          !window.__handoff.execution
        )
          window.__handoff.execution =
            performance.now() - window.__handoff.start;
        if (
          [...root.querySelectorAll("[data-message-id]")].some((n) =>
            n.textContent.includes(marker),
          ) &&
          !window.__handoff.latest
        )
          window.__handoff.latest = performance.now() - window.__handoff.start;
      });
      obs.observe(document.body, { childList: true, subtree: true });
      window.__stopHandoff = () => obs.disconnect();
    },
    { marker, group },
  );
}
export async function reviewChatHandoff(page) {
  const checks = [],
    timings = {};
  const check = (name, v) => {
    assert.ok(v, name);
    checks.push(name);
  };
  const qa = async (q = "") =>
    JSON.parse((await page.fetch("/__qa/chat-prefetch?" + q)).body);
  await page.goto(
    "http://127.0.0.1:4485/__qa/chat-prefetch?reset=1&delay=50&running=1&statusDelay=10000",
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
    key,
  );
  await page.fetch("/__qa/navigation?count=80");
  await page.goto("http://127.0.0.1:4485/#/agents");
  await page.waitForFunction(
    async (key) => {
      return new Promise((resolve) => {
        const r = indexedDB.open("acs-chat-history", 1);
        r.onsuccess = () => {
          const db = r.result,
            tx = db.transaction("previews"),
            q = tx.objectStore("previews").get(key);
          q.onsuccess = () => {
            const c = q.result ? JSON.parse(q.result.value).caches : {};
            resolve(
              c.direct?.length === 3 &&
                c.group?.some(([, r]) =>
                  r.value.page.turns.some((t) => t.id === "handoff-turn"),
                ),
            );
          };
          tx.oncomplete = () => db.close();
        };
      });
    },
    key,
    { timeout: 5000 },
  );
  check("unopened group execution state is prefetched", true);
  await qa("push=1");
  await page.goto("http://127.0.0.1:4485/#/chat");
  await page.waitForFunction(() =>
    performance
      .getEntriesByType("resource")
      .some(
        (r) =>
          r.name.endsWith("/api/chat/pending-tasks") &&
          r.responseStatus === 200,
      ),
  );
  await qa(`hold=${D}:tail&bump=${D}`);
  await page.waitForFunction(
    async (id) => {
      const r = await fetch("/__qa/chat-prefetch").then((r) => r.json());
      return r.reads.some(
        (row) =>
          row.id === id &&
          row.version === 2 &&
          row.kind === "tail" &&
          !row.ended,
      );
    },
    D,
    { timeout: 5000 },
  );
  check(
    "direct list shows a new preview while its history request is still pending",
    await page.evaluate(() =>
      document.body.innerText.includes(
        "prefetch-33333333-3333-4333-8333-333333333334-v2",
      ),
    ),
  );
  await observe(page, `handoff new authoritative message 2`);
  await page.click('text="预加载私聊 2"');
  await page.waitForFunction(() => window.__handoff.execution > 0, undefined, {
    timeout: 1500,
  });
  timings.directExecution = await page.evaluate(
    () => window.__handoff.execution,
  );
  check(
    "already received execution feedback renders before the delayed per-room pending/log reads finish",
    timings.directExecution < 1000,
  );
  let state = await qa();
  check(
    "opening direct chat neither aborts nor duplicates the pending background request",
    state.reads.filter(
      (r) => r.id === D && r.version === 2 && r.kind === "tail",
    ).length === 1 &&
      !state.reads.find(
        (r) => r.id === D && r.version === 2 && r.kind === "tail",
      ).ended,
  );
  await qa(`release=${D}:tail`);
  await page.waitForFunction(() => window.__handoff.latest > 0, undefined, {
    timeout: 1500,
  });
  check(
    "direct latest message comes from that original successful request",
    (await qa()).reads.find(
      (r) => r.id === D && r.version === 2 && r.kind === "tail",
    ).finished === true,
  );
  await page.evaluate(() => window.__stopHandoff());
  await qa(`hold=${G}:tail&bump=${G}`);
  await page.waitForFunction(
    async (id) => {
      const r = await fetch("/__qa/chat-prefetch").then((r) => r.json());
      return r.reads.some(
        (row) =>
          row.id === id &&
          row.version === 2 &&
          row.kind === "tail" &&
          !row.ended,
      );
    },
    G,
    { timeout: 5000 },
  );
  await observe(
    page,
    `prefetch-${G}-v2 handoff new authoritative message 2`,
    true,
  );
  await page.click('text="预加载群聊 2"');
  await page.waitForFunction(
    () =>
      !!document.querySelector('[data-group-turn="handoff-turn"]') &&
      window.__handoff.execution > 0,
    undefined,
    { timeout: 1500 },
  );
  timings.groupExecution = await page.evaluate(
    () => window.__handoff.execution,
  );
  check(
    "cached live group execution renders without waiting for a new conversation response",
    timings.groupExecution < 1000,
  );
  state = await qa();
  check(
    "opening group retains and shares the same pending request",
    state.reads.filter(
      (r) => r.id === G && r.version === 2 && r.kind === "tail",
    ).length === 1 &&
      !state.reads.find(
        (r) => r.id === G && r.version === 2 && r.kind === "tail",
      ).ended,
  );
  await qa(`release=${G}:tail`);
  await page.waitForFunction(
    () =>
      [
        ...document.querySelectorAll(".issue-group-room [data-message-id]"),
      ].some((n) =>
        n.textContent.includes("handoff new authoritative message 2"),
      ),
    undefined,
    { timeout: 1500 },
  );
  check(
    "group newest message arrives from the retained successful request",
    (await qa()).reads.find(
      (r) => r.id === G && r.version === 2 && r.kind === "tail",
    ).finished === true,
  );
  await page.evaluate(() => window.__stopHandoff());
  await page.fetch("/__qa/navigation?count=180");
  await qa(`hold=${D3}:tail&bump=${D3}`);
  await qa(`hold=${D3}:gap`);
  await page.waitForFunction(
    async (id) => {
      const r = await fetch("/__qa/chat-prefetch").then((r) => r.json());
      return r.reads.some(
        (row) =>
          row.id === id &&
          row.version === 2 &&
          row.kind === "tail" &&
          !row.ended,
      );
    },
    D3,
    { timeout: 5000 },
  );
  await page.click('text="预加载私聊 3"');
  await qa(`release=${D3}:tail`);
  await page.waitForFunction(
    () =>
      document
        .querySelector(".chat-main")
        ?.textContent.includes(
          "prefetch-33333333-3333-4333-8333-333333333335-v2 handoff new authoritative message 2",
        ),
    undefined,
    { timeout: 1500 },
  );
  state = await qa();
  check(
    "latest direct tail renders while missing older pages are still pending",
    state.reads.some((r) => r.id === D3 && r.kind === "gap" && !r.ended),
  );
  await qa(`release=${D3}:gap`);
  await page.fetch("/__qa/navigation?count=280");
  await qa(`hold=${G}:tail&bump=${G}`);
  await qa(`hold=${G}:gap`);
  await page.waitForFunction(
    async (id) => {
      const r = await fetch("/__qa/chat-prefetch").then((r) => r.json());
      return r.reads.some(
        (row) =>
          row.id === id &&
          row.version === 3 &&
          row.kind === "tail" &&
          !row.ended,
      );
    },
    G,
    { timeout: 5000 },
  );
  await page.click('text="预加载群聊 2"');
  await qa(`release=${G}:tail`);
  await page.waitForFunction(
    () =>
      document
        .querySelector(".issue-group-room")
        ?.textContent.includes(
          "prefetch-44444444-4444-4444-8444-444444444445-v3 handoff new authoritative message 3",
        ),
    undefined,
    { timeout: 1500 },
  );
  state = await qa();
  check(
    "latest group tail renders while older group gap pages are pending",
    state.reads.some((r) => r.id === G && r.kind === "gap" && !r.ended),
  );
  await qa(`release=${G}:gap`);
  await qa("statusDelay=0");
  return {
    synthetic: true,
    independentQA: false,
    checks,
    timings,
    delayedExecutionMs: 10000,
  };
}
