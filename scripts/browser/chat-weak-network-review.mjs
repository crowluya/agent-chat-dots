import assert from "node:assert/strict";
const A = "33333333-3333-4333-8333-333333333333",
  B = "33333333-3333-4333-8333-333333333334",
  C = "33333333-3333-4333-8333-333333333335";
const G = "44444444-4444-4444-8444-444444444445",
  H = "44444444-4444-4444-8444-444444444444";
export async function reviewWeakNetwork(page) {
  const checks = [];
  const check = (name, ok) => {
    assert.ok(ok, name);
    checks.push(name);
    console.log("PASS", name);
  };
  const qa = async (q) =>
    JSON.parse((await page.fetch("/__qa/weak-network?" + (q || ""))).body);
  const requests = (state, id) => state.requests.filter((r) => r.id === id);
  const draft = () =>
    page.evaluate(
      () =>
        document.querySelector(".chat-main .group-rich-editor")?.textContent,
    );
  const fill = (text) => page.fill(".chat-main .group-rich-editor", text);
  const enter = () => page.press(".chat-main .group-rich-editor", "Enter");
  const open = async (id, kind = "direct") => {
    await page.click(
      kind === "group"
        ? `.chat-sidebar button[data-conversation-id="${id}"]`
        : `.chat-sidebar button:has-text("预加载私聊 ${[A, B, C].indexOf(id) + 1}")`,
    );
    await page.waitForFunction(
      ({ id, kind }) =>
        location.hash ===
          `#/chat/${kind === "group" ? "groups" : "direct"}/${id}` &&
        !!document.querySelector(`.chat-main[data-chat-room="${id}"]`) &&
        !!document.querySelector(
          kind === "group"
            ? ".issue-group-room .group-rich-editor"
            : ".direct-chat-room .group-rich-editor",
        ),
      { id, kind },
    );
  };
  const send = async () => {
    await page.waitForSelector(
      ".chat-main .composer-footer button:not([disabled]), .direct-composer-footer button:not([disabled])",
    );
    await page.click(
      ".chat-main .composer-footer button, .direct-composer-footer button",
    );
  };
  const waitRequests = async (id, n) =>
    page.waitForFunction(
      async ({ id, n }) => {
        const v = await fetch("/__qa/weak-network").then((r) => r.json());
        return v.requests.filter((r) => r.id === id).length >= n;
      },
      { id, n },
      { timeout: 2500 },
    );
  const waitSettled = async (kind, id) =>
    page.waitForFunction(
      ({ kind, id }) =>
        !Object.keys(sessionStorage).some(
          (k) =>
            k.startsWith("acs-chat-submission:v1:") &&
            k.includes(`"composer-${kind}"`) &&
            k.includes(id),
        ),
      { kind, id },
      { timeout: 3000 },
    );
  await page.goto("http://127.0.0.1:4488/__qa/weak-network?reset=1");
  // Clear only this test identity's records on the isolated fixture origin.
  await page.evaluate(async () => {
    const owner = JSON.stringify([
      "handoff-fixture",
      "qa-user",
      "11111111-1111-4111-8111-111111111111",
    ]);
    await new Promise((resolve, reject) => {
      const r = indexedDB.open("acs-chat-history", 1);
      r.onsuccess = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains("previews")) {
          db.close();
          resolve(true);
          return;
        }
        const tx = db.transaction("previews", "readwrite");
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
  await page.goto("http://127.0.0.1:4488/#/agents");
  await page.waitForFunction(
    async () => {
      const v = await fetch("/__qa/weak-network").then((r) => r.json());
      return (
        new Set(v.histories.filter((r) => r.finished).map((r) => r.id)).size ===
        5
      );
    },
    undefined,
    { timeout: 5000 },
  );
  // Reload from a warm disk preview with every fresh group read held.
  await page.goto("http://127.0.0.1:4488/__qa/weak-network");
  await qa(`hold=group:${G}:history`);
  await page.goto("http://127.0.0.1:4488/#/agents");
  await page.waitForFunction(
    async (id) => {
      const v = await fetch("/__qa/weak-network").then((r) => r.json());
      return v.histories.some((r) => r.id === id && !r.ended);
    },
    G,
    { timeout: 5000 },
  );
  await page.click('loc=role:button[name="Chat"]');
  await open(G, "group");
  check(
    "cached group history remains visible while validation is held",
    await page.evaluate(
      () =>
        document.querySelectorAll(".issue-group-room [data-message-id]")
          .length > 0,
    ),
  );
  await fill("草稿在历史校验期间仍可输入");
  await enter();
  check(
    "cached group accepts real text input without granting send permission",
    (await draft()) === "草稿在历史校验期间仍可输入" &&
      requests(await qa(), G).length === 0,
  );
  await qa(`release=group:${G}:history&show=group:${G}`);
  await page.waitForSelector(
    ".issue-group-room .composer-footer button:not([disabled])",
  );
  check(
    "history reconciliation preserves the local draft",
    (await draft()) === "草稿在历史校验期间仍可输入",
  );
  await qa(`hold=direct:${A}:send&hold=direct:${B}:send`);
  await open(A);
  await fill("first A submission");
  await send();
  await waitRequests(A, 1);
  await fill("new draft A while waiting");
  check(
    "pending direct submission keeps the editor usable",
    (await draft()) === "new draft A while waiting",
  );
  await open(B);
  await fill("first B submission");
  await send();
  await waitRequests(B, 1);
  await fill("new draft B while waiting");
  check(
    "B sends independently while A is still waiting",
    requests(await qa(), A).length === 1 &&
      requests(await qa(), B).length === 1,
  );
  await qa(`release=direct:${A}:send`);
  await waitSettled("direct", A);
  check(
    "A acknowledgement cannot clear or unlock B",
    (await draft()) === "new draft B while waiting" &&
      (await page.evaluate(
        () =>
          document.querySelector(".direct-composer-footer button")?.disabled,
      )),
  );
  await open(A);
  check(
    "A acknowledgement preserves edits made after submit",
    (await draft()) === "new draft A while waiting",
  );
  await qa(`release=direct:${B}:send`);
  await waitSettled("direct", B);
  await open(B);
  check(
    "B acknowledgement preserves its own new draft",
    (await draft()) === "new draft B while waiting",
  );
  await qa(`hold=direct:${A}:send`);
  await open(A);
  await fill("same text ABA");
  await send();
  await waitRequests(A, 2);
  await fill("");
  await fill("same text ABA");
  await qa(`release=direct:${A}:send`);
  await waitSettled("direct", A);
  check(
    "deleting and retyping identical content remains a newer draft",
    (await draft()) === "same text ABA",
  );
  await open(G, "group");
  await qa(`hold=group:${G}:send&hold=group:${G}:history&hide=group:${G}`);
  await fill("original group submission");
  await send();
  await waitRequests(G, 1);
  await fill("new group draft during pending");
  await open(H, "group");
  await open(G, "group");
  await enter();
  await enter();
  check(
    "group remount retains pending lock and draft without duplicate POST",
    requests(await qa(), G).length === 1 &&
      (await draft()) === "new group draft during pending",
  );
  await page.click('loc=role:button[name="Agents"]');
  await qa(`release=group:${G}:send`);
  await waitSettled("group", G);
  await page.click('loc=role:button[name="Chat"]');
  await page.waitForSelector(".chat-main .group-rich-editor");
  check(
    "ACK while Chat is unmounted settles the original room without losing new draft",
    (await draft()) === "new group draft during pending",
  );
  await qa(`release=group:${G}:history&show=group:${G}`);
  // An uncertain native submission remains protected while the next draft is edited.
  await open(C);
  await fill("native uncertain original");
  await qa("failure=502");
  await send();
  await waitRequests(C, 1);
  await page.waitForSelector(".direct-chat-room .unknown-send");
  await fill("next native draft");
  await enter();
  check(
    "native uncertain allows writing but never auto-resends",
    requests(await qa(), C).length === 1 &&
      (await draft()) === "next native draft",
  );
  await page.click(
    '.direct-chat-room .unknown-send button:has-text("Refresh and verify")',
  );
  await page.waitForFunction(
    () => !!document.querySelector(".direct-chat-room .unknown-send"),
  );
  check(
    "matching native text is a candidate rather than automatic confirmation",
    await page.evaluate(
      () => !!document.querySelector(".direct-chat-room .unknown-send"),
    ),
  );
  // A group retry is explicit and uses the identical server idempotency key/body.
  await open(H, "group");
  await fill("group uncertain frozen payload");
  await page.waitForSelector(
    ".issue-group-room .composer-footer button:not([disabled])",
  );
  await qa(`failure=502&hold=group:${H}:history&hide=group:${H}`);
  await send();
  await waitRequests(H, 1);
  await page.waitForSelector(".issue-group-room .unknown-send");
  await fill("new group draft after failure");
  await qa("failure=0");
  await page.click(
    '.issue-group-room .unknown-send button:has-text("Retry original message")',
  );
  await waitRequests(H, 2);
  await waitSettled("group", H);
  const retry = requests(await qa(), H);
  check(
    "explicit group retry retains the original id and frozen payload",
    retry.length === 2 &&
      JSON.stringify(retry[0].payload) === JSON.stringify(retry[1].payload),
  );
  check(
    "group retry ACK preserves the new draft",
    (await draft()) === "new group draft after failure",
  );
  await qa(`release=group:${H}:history&show=group:${H}`);
  // IME composition cannot dispatch and cannot be replaced by a delayed ACK.
  await open(B);
  await qa(`hold=direct:${B}:send`);
  await fill("before IME");
  await send();
  await waitRequests(B, 2);
  await page.evaluate(() =>
    document
      .querySelector(".group-rich-editor")
      .dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true, data: "" }),
      ),
  );
  await qa(`release=direct:${B}:send`);
  await page.waitForFunction(
    async (id) =>
      (await fetch("/__qa/weak-network").then((r) => r.json())).writes.some(
        (w) =>
          w.id === id && w.payload.content === "before IME" && w.acknowledged,
      ),
    B,
    { timeout: 2500 },
  );
  await fill("中文组合期间的新草稿");
  await page.evaluate(() =>
    document.querySelector(".group-rich-editor").dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        bubbles: true,
        isComposing: true,
      }),
    ),
  );
  check(
    "IME Enter never submits a candidate",
    requests(await qa(), B).length === 2,
  );
  await page.evaluate(() =>
    document.querySelector(".group-rich-editor").dispatchEvent(
      new CompositionEvent("compositionend", {
        bubbles: true,
        data: "中文组合期间的新草稿",
      }),
    ),
  );
  await waitSettled("direct", B);
  check(
    "ACK during composition preserves the completed Chinese draft",
    (await draft()) === "中文组合期间的新草稿",
  );
  return { checks, fixtureOnly: true, independentQA: false };
}
