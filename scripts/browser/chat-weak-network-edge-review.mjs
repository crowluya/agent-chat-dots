import assert from "node:assert/strict";
const A = "33333333-3333-4333-8333-333333333333",
  B = "33333333-3333-4333-8333-333333333334",
  H = "44444444-4444-4444-8444-444444444444";
export async function reviewWeakNetworkEdges(page) {
  const checks = [];
  const check = (name, ok) => {
    assert.ok(ok, name);
    checks.push(name);
    console.log("PASS", name);
  };
  const qa = async (q) =>
    JSON.parse((await page.fetch("/__qa/weak-network?" + (q || ""))).body);
  const open = async (id, kind = "direct") => {
    await page.click(
      kind === "group"
        ? `.chat-sidebar button[data-conversation-id="${id}"]`
        : `.chat-sidebar button:has-text("预加载私聊 ${id === A ? 1 : 2}")`,
    );
    await page.waitForSelector(
      `.chat-main[data-chat-room="${id}"] .group-rich-editor`,
    );
  };
  const fill = (v) => page.fill(".chat-main .group-rich-editor", v);
  const draft = () =>
    page.evaluate(
      () =>
        document.querySelector(".chat-main .group-rich-editor")?.textContent,
    );
  const send = async () => {
    await page.waitForSelector(
      ".chat-main .composer-footer button:not([disabled]), .direct-composer-footer button:not([disabled])",
    );
    await page.click(
      ".chat-main .composer-footer button, .direct-composer-footer button",
    );
  };
  const waitRequest = async (id, n) =>
    page.waitForFunction(
      async ({ id, n }) =>
        (
          await fetch("/__qa/weak-network").then((r) => r.json())
        ).requests.filter((r) => r.id === id).length >= n,
      { id, n },
      { timeout: 2500 },
    );
  const count = async (id) =>
    (await qa()).requests.filter((r) => r.id === id).length;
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
  // Revocation retires the operation before its delayed POST response arrives.
  await open(A);
  await fill("late A acknowledgement after revoke");
  let n = await count(A);
  await qa(`hold=direct:${A}:send`);
  await send();
  await waitRequest(A, n + 1);
  await qa(`deny=direct:${A}`);
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".direct-chat-room [data-message-id]")
        .length === 0 &&
      !!document.querySelector('.direct-chat-room [role="alert"]'),
    undefined,
    { timeout: 6000 },
  );
  await fill("local draft after permission loss");
  const before = await page.evaluate(
    () =>
      performance
        .getEntriesByType("resource")
        .filter((r) =>
          r.name.endsWith("/33333333-3333-4333-8333-333333333333/messages"),
        ).length,
  );
  await qa(`release=direct:${A}:send`);
  await page.waitForFunction(
    (n) =>
      performance
        .getEntriesByType("resource")
        .filter((r) =>
          r.name.endsWith("/33333333-3333-4333-8333-333333333333/messages"),
        ).length > n,
    before,
    { timeout: 2500 },
  );
  check(
    "revocation prevents a late accepted POST from reviving cleared history",
    await page.evaluate(
      () =>
        document.querySelectorAll(".direct-chat-room [data-message-id]")
          .length === 0,
    ),
  );
  check(
    "permission loss preserves local draft editing",
    (await draft()) === "local draft after permission loss",
  );
  await qa(`allow=direct:${A}`);
  await page.reload();
  await page.waitForSelector(
    `.chat-main[data-chat-room="${A}"] .group-rich-editor`,
  );
  await fill("accepted before history outage");
  n = await count(A);
  await qa(`hold=direct:${A}:send`);
  await send();
  await waitRequest(A, n + 1);
  await fill("next draft during history outage");
  await qa(`historyStatus=direct:${A}:503&release=direct:${A}:send`);
  await waitSettled("direct", A);
  check(
    "a history read failure after ACK does not create an uncertain send",
    !(await page.evaluate(
      () => !!document.querySelector(".direct-chat-room .unknown-send"),
    )) && (await draft()) === "next draft during history outage",
  );
  await qa(`historyStatus=direct:${A}:200`);
  // A malformed acknowledgement requires exact group history confirmation.
  await open(H, "group");
  await fill("malformed group ACK");
  await page.waitForSelector(".composer-footer button:not([disabled])");
  n = await count(H);
  await qa(`malformed=1&hold=group:${H}:history&hide=group:${H}`);
  await send();
  await waitRequest(H, n + 1);
  await page.waitForSelector(".issue-group-room .unknown-send");
  await fill("draft after malformed ACK");
  check("malformed group ACK keeps an explicit uncertain submission", true);
  await page.click(
    '.issue-group-room .unknown-send button:has-text("Refresh and verify")',
  );
  await qa(`malformed=0&release=group:${H}:history&show=group:${H}`);
  await waitSettled("group", H);
  check(
    "exact client ID history confirmation preserves edits and never resends",
    (await count(H)) === n + 1 &&
      (await draft()) === "draft after malformed ACK",
  );
  // Reload cannot replay an old submission; its local record becomes uncertain.
  await fill("group before reload");
  await page.waitForSelector(".composer-footer button:not([disabled])");
  n = await count(H);
  await qa(`hold=group:${H}:send&hold=group:${H}:history&hide=group:${H}`);
  await send();
  await waitRequest(H, n + 1);
  await fill("group new draft before reload");
  await page.reload();
  await page.waitForSelector(".issue-group-room .unknown-send");
  check(
    "reload retains the new draft and downgrades a pending request to uncertain",
    (await draft()) === "group new draft before reload" &&
      (await count(H)) === n + 1,
  );
  await qa(
    `release=group:${H}:send&release=group:${H}:history&show=group:${H}`,
  );
  await waitSettled("group", H);
  check(
    "reload recovers by exact history correlation without an automatic POST",
    (await draft()) === "group new draft before reload" &&
      (await count(H)) === n + 1,
  );
  // Actual clipboard uploads and in-flight deletion/paste protection.
  await open(A);
  await fill("image message before send");
  const paste = async (name) =>
    page.evaluate((name) => {
      const bytes = Uint8Array.from(
        atob(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
        ),
        (c) => c.charCodeAt(0),
      );
      const data = new DataTransfer();
      data.items.add(new File([bytes], name, { type: "image/png" }));
      document.querySelector(".group-rich-editor").dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: data,
        }),
      );
    }, name);
  await paste("weak-photo-1.png");
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".group-rich-editor [data-image-id]").length ===
      1,
  );
  await paste("weak-photo-2.png");
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".group-rich-editor [data-image-id]").length ===
      2,
  );
  const images = await page.evaluate(() =>
    [...document.querySelectorAll(".group-rich-editor [data-image-id]")].map(
      (n) => n.dataset.imageId,
    ),
  );
  const traffic = (await qa()).traffic,
    deletes = traffic.filter((r) => r.method === "DELETE").length,
    uploads = traffic.filter((r) => r.path === "/api/upload-file").length;
  n = await count(A);
  await qa(`partial=1&hold=direct:${A}:send`);
  await send();
  await waitRequest(A, n + 1);
  await page.click(".group-rich-editor");
  await page.evaluate(() => {
    const image = document.querySelector(".group-rich-editor [data-image-id]"),
      range = document.createRange();
    range.selectNode(image);
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(range);
  });
  await page.press(".group-rich-editor", "Backspace");
  await page.keyboard.insertText("edited while image send waits");
  await paste("must-not-upload.png");
  const pending = await qa();
  check(
    "editing an in-flight image never deletes it or starts another upload",
    pending.traffic.filter((r) => r.method === "DELETE").length === deletes &&
      pending.traffic.filter((r) => r.path === "/api/upload-file").length ===
        uploads,
  );
  await qa(`release=direct:${A}:send&partial=0`);
  await waitSettled("direct", A);
  const savedFiles = await page.evaluate(() => {
    const k = Object.keys(sessionStorage).find(
      (k) => k.includes('"queue-files"') && k.includes('"handoff-fixture"'),
    );
    return JSON.parse(sessionStorage.getItem(k) || "[]");
  });
  check(
    "partial binding consumes only accepted image and retains the unbound draft attachment",
    !savedFiles.some((f) => f.id === images[0]) &&
      savedFiles.some((f) => f.id === images[1]) &&
      (await draft()).includes("edited while image send waits"),
  );
  // Recovery metadata is authoritative across a group remount and delayed DELETE.
  await open(H, "group");
  await fill("");
  await qa(`restore=1&hold=group:${H}:restore`);
  await page.waitForSelector(".issue-group-room .restore-notice button", {
    timeout: 6000,
  });
  await page.click(".issue-group-room .restore-notice button");
  await page.waitForFunction(
    () =>
      document.querySelector(".group-rich-editor")?.textContent ===
      "recovered queue text",
  );
  await fill("edited while queue recovery waits");
  await open(B);
  await open(H, "group");
  check(
    "queue recovery survives remount without replacing edits or quote",
    (await draft()) === "edited while queue recovery waits" &&
      (await page.evaluate(() =>
        document
          .querySelector(".group-draft-quote")
          ?.textContent.includes("quoted parent"),
      )),
  );
  await qa(`release=group:${H}:restore&restore=0`);
  await page.waitForFunction(
    () => !document.querySelector(".issue-group-room .restore-notice"),
    undefined,
    { timeout: 6000 },
  );
  const deletesBefore = (await qa()).traffic.filter(
    (r) => r.method === "DELETE" && r.path.includes("/api/attachments/"),
  ).length;
  await page.click('.group-pending-file button[aria-label="Remove report.md"]');
  check(
    "removing a recovered non-owned attachment is local and never deletes the source",
    (await qa()).traffic.filter(
      (r) => r.method === "DELETE" && r.path.includes("/api/attachments/"),
    ).length === deletesBefore,
  );
  // A stale recovery notice must not reapply after ACK consumed its queue metadata.
  await send();
  await waitSettled("group", H);
  await open(B);
  await qa("restore=1");
  await open(H, "group");
  await page.waitForSelector(".issue-group-room .restore-notice button", {
    timeout: 6000,
  });
  await page.click(".issue-group-room .restore-notice button");
  await page.waitForFunction(
    () => !document.querySelector(".issue-group-room .restore-notice"),
    undefined,
    { timeout: 6000 },
  );
  check(
    "a consumed queue recovery never refills an empty draft after ACK and room remount",
    (await draft()) === "",
  );
  await open(A);
  await fill("native null ACK");
  await qa("malformed=1");
  await send();
  await page.waitForSelector(".direct-chat-room .unknown-send", {
    timeout: 6000,
  });
  n = await count(A);
  await fill("new draft after native null ACK");
  await page.press(".chat-main .group-rich-editor", "Enter");
  check(
    "a null native ACK remains uncertain and cannot release a duplicate send",
    (await count(A)) === n &&
      (await draft()) === "new draft after native null ACK",
  );
  await qa("malformed=0");
  return { checks, fixtureOnly: true, independentQA: false };
}
