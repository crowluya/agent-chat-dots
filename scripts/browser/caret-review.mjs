// Run against mobile-fixture-server.mjs --context-usage --inline-composer.
// Uses native keyboard and Chromium's composition protocol, never real Agents.
export async function verifyCaret({ page, output }) {
  const checks = [],
    results = [];
  const check = (ok, name) => {
    if (!ok) throw Error(name);
    checks.push(name);
    console.log("PASS", name);
  };
  const direct =
    "http://127.0.0.1:4484/#/chat/direct/33333333-3333-4333-8333-333333333333";
  await page.goto(direct);
  await page.reload();
  await page.waitForSelector(".group-rich-editor");
  await page.evaluate(() => {
    performance.setResourceTimingBufferSize(10000);
    window.__caretRebuilds = [];
    const original = Element.prototype.replaceChildren;
    Element.prototype.replaceChildren = function (...nodes) {
      if (this.matches?.(".group-rich-editor"))
        window.__caretRebuilds.push({
          text: this.textContent,
          at: performance.now(),
        });
      return original.apply(this, nodes);
    };
  });
  const prepare = async (text) => {
    await page.fill(".group-rich-editor", text);
    await page.press(".group-rich-editor", "End");
    await page.evaluate(() => {
      window.__caretRebuilds = [];
      window.__caretStarted = performance.now();
    });
  };
  const result = async (expected) =>
    page.evaluate((expected) => {
      const editor = document.querySelector(".group-rich-editor"),
        selection = getSelection(),
        range = document.createRange();
      range.selectNodeContents(editor);
      if (editor.contains(selection.anchorNode))
        range.setEnd(selection.anchorNode, selection.anchorOffset);
      return {
        expected,
        actual: editor.textContent,
        beforeCaret: range.toString(),
        rebuilds: window.__caretRebuilds.length,
        refreshes: performance
          .getEntriesByType("resource")
          .filter(
            (e) =>
              e.startTime >= window.__caretStarted &&
              /\/api\/chat\/sessions(?:\?|$)/.test(e.name),
          ).length,
      };
    }, expected);
  await page.click('[data-conversation-kind="group"]');
  await page.waitForSelector(".group-rich-editor");
  await prepare("");
  const group = "group typing while background polling ".repeat(15);
  await page.keyboard.type(group, { delay: 28 });
  let r = await result(group);
  results.push(r);
  check(
    r.actual === group &&
      r.beforeCaret === group &&
      r.rebuilds === 0 &&
      r.refreshes >= 2,
    "group typing across multiple actual list refreshes preserves exact text and caret",
  );
  await prepare("左右");
  await page.press(".group-rich-editor", "ArrowLeft");
  const middle = "middle edit preserves selection ".repeat(13);
  await page.keyboard.type(middle, { delay: 28 });
  r = await result("左" + middle + "右");
  results.push(r);
  check(
    r.actual === r.expected &&
      r.beforeCaret === "左" + middle &&
      r.rebuilds === 0 &&
      r.refreshes >= 2,
    "middle-of-message typing stays in place across background refreshes",
  );
  await prepare("前后");
  await page.press(".group-rich-editor", "ArrowLeft");
  for (let i = 0; i < 8; i++) {
    for (const text of ["g", "guang", "光标"])
      await page.cdp("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    await page.cdp("Input.insertText", { text: "光标" });
  }
  await page.keyboard.insertText("继续");
  r = await result("前" + "光标".repeat(8) + "继续后");
  results.push(r);
  check(
    r.actual === r.expected &&
      r.beforeCaret === "前" + "光标".repeat(8) + "继续" &&
      r.rebuilds === 0,
    "Chinese composition commits preserve insertion point and following text",
  );
  await page.goto(direct);
  await page.waitForSelector(".direct-chat-room .group-rich-editor");
  await prepare("");
  const directText = "direct background polling ".repeat(16);
  await page.keyboard.type(directText, { delay: 28 });
  r = await result(directText);
  results.push(r);
  check(
    r.actual === directText &&
      r.beforeCaret === directText &&
      r.rebuilds === 0 &&
      r.refreshes >= 2,
    "direct chat typing survives multiple list refreshes",
  );
  await prepare("前后");
  await page.press(".group-rich-editor", "ArrowLeft");
  await page.fetch("/__qa/inline-composer?delay=800");
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(
      new File(
        [
          Uint8Array.from(
            atob(
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=",
            ),
            (c) => c.charCodeAt(0),
          ),
        ],
        "caret.png",
        { type: "image/png" },
      ),
    );
    document.querySelector(".group-rich-editor").dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      }),
    );
  });
  await page.keyboard.insertText("上传时输入");
  await page.waitForSelector("[data-image-id] img");
  check(
    await page.evaluate(() => {
      const root = document.querySelector(".group-rich-editor"),
        image = root.querySelector("[data-image-id]"),
        range = document.createRange();
      range.selectNodeContents(root);
      range.setStartAfter(image);
      return range.toString() === "上传时输入后";
    }),
    "upload completion preserves text typed after a pending image",
  );
  // The upload test leaves the caret immediately before the trailing 后.
  // macOS End scrolls rather than moving the insertion point.
  await page.evaluate(() => (window.__caretRebuilds = []));
  await page.click(".composer-image-content > button");
  await page.waitForFunction(() => !document.querySelector("[data-image-id]"));
  await page.keyboard.insertText("X");
  r = await result("前上传时输入X后");
  results.push(r);
  check(
    r.actual === r.expected &&
      r.beforeCaret === "前上传时输入X" &&
      r.rebuilds === 0,
    "asynchronous image deletion keeps surrounding text nodes and caret intact",
  );
  await page.fetch("/__qa/inline-composer");
  await page.click('button[aria-label="发送消息"]');
  await page.waitForFunction(
    () => !document.querySelector(".group-rich-editor").textContent,
  );
  await page.keyboard.insertText("下一条");
  r = await result("下一条");
  check(
    r.actual === "下一条" && r.beforeCaret === "下一条",
    "acknowledged send clears the draft and subsequent typing starts normally",
  );
  await page.click('[data-conversation-kind="group"]');
  await page.waitForSelector(".issue-group-room .group-rich-editor");
  check(
    await page.evaluate(
      () =>
        document.querySelector(".group-rich-editor").textContent ===
        "前" + "光标".repeat(8) + "继续后",
    ),
    "switching conversations still restores each distinct draft",
  );
  const fs = await import("node:fs/promises");
  await fs.writeFile(
    output,
    JSON.stringify(
      { passed: checks.length, checks, results, independentQA: false },
      null,
      2,
    ),
  );
  return checks;
}
