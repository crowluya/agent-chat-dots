// ego-browser regression against mobile-fixture-server --rich-composer only.
// Synthetic messages/uploads; never sends a real Agent task.
export async function verifyGroupRichComposer({ page, output, upload }) {
  const checks = [];
  const check = (ok, name) => {
    if (!ok) throw Error(name);
    checks.push(name);
    console.log("PASS", name);
  };
  const editor = ".group-rich-editor";
  const draftKey =
    "issue-group-draft:qa-user:11111111-1111-4111-8111-111111111111:44444444-4444-4444-8444-444444444444";
  const state = () =>
    page.evaluate(
      (key) => ({
        draft: sessionStorage.getItem(key),
        html: document.querySelector(".group-rich-editor").innerHTML,
        quote: document.querySelector(".group-draft-quote")?.textContent,
      }),
      draftKey,
    );
  const posts = () =>
    page.evaluate(
      async () => (await (await fetch("/__qa/operations")).json()).groupPosts,
    );
  await page.fill(editor, "");
  await page.click('button[aria-label="引用Mika的消息"]');
  check(
    (await state()).quote.includes("我已核对布局。"),
    "quote preview shows original speaker and content",
  );
  await page.fill(editor, "请让 @hermes");
  await page.waitForSelector(".inline-mention-picker");
  check(
    await page.evaluate(
      () =>
        document.querySelectorAll(".inline-mention-picker [role=option]")
          .length === 1,
    ),
    "typing @ filters group members inline",
  );
  const count = (await posts()).length;
  await page.press(editor, "Enter");
  check(
    (await posts()).length === count,
    "Enter chooses mention without sending",
  );
  await page.keyboard.insertText(" 按引用修改代码");
  check(
    (await state()).html.includes('contenteditable="false"'),
    "chosen Agent is an atomic inline mention chip",
  );
  check(
    (await state()).draft.includes(
      "mention://agent/548b9217-6c79-475b-a344-c066dd153f57",
    ),
    "mention persists stable Agent ID",
  );
  await page.evaluate(() => {
    const root = document.querySelector(".group-rich-editor");
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode()))
      if (node.textContent.includes("按引用修改代码")) break;
    const r = document.createRange();
    r.setStart(node, node.textContent.indexOf("按引用修改代码"));
    r.setEnd(node, node.textContent.length);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await page.click('button[aria-label="加粗"]');
  check(
    /<(b|strong)>/.test((await state()).html) &&
      (await state()).draft.includes("**按引用修改代码**"),
    "bold formatting stores portable Markdown",
  );
  await page.reload();
  await page.waitForSelector(editor);
  check(
    (await state()).html.includes("composer-mention") &&
      /<(b|strong)>/.test((await state()).html) &&
      (await state()).quote.includes("我已核对布局。"),
    "rich draft and quote survive reload",
  );
  await page.setInputFiles(".issue-group-room input[type=file]", [upload]);
  await page.waitForSelector(".group-pending-file img");
  await page.waitForFunction(
    () => document.querySelector(".group-pending-file img")?.naturalWidth > 0,
  );
  check(
    await page.evaluate(
      () => document.querySelector(".group-pending-file img").naturalWidth > 0,
    ),
    "upload produces a decoded image thumbnail before sending",
  );
  await page.hover(".group-pending-file .image-attachment");
  await page.waitForSelector(".attachment-hover-preview img");
  check(
    await page.evaluate(() => {
      const e = document.querySelector(".attachment-hover-preview img");
      return getComputedStyle(e).objectFit === "contain" && e.naturalWidth > 0;
    }),
    "hover displays complete image without cropping",
  );
  await page.mouse.move(10, 10);
  await page.click(".group-pending-file .image-attachment");
  await page.waitForSelector("dialog .file-preview-image");
  check(
    await page.evaluate(
      () => !!document.querySelector("dialog .file-preview-image"),
    ),
    "image opens full preview on click for touch devices",
  );
  await page.press("dialog", "Escape");
  await page.click('button[aria-label="发送群消息"]');
  await page.waitForFunction(
    async (n) =>
      (await (await fetch("/__qa/operations")).json()).groupPosts.length > n,
    count,
  );
  const sent = (await posts()).at(-1);
  check(
    sent.reply_to === "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa",
    "send includes quoted source ID",
  );
  check(
    sent.agent_id === "548b9217-6c79-475b-a344-c066dd153f57",
    "inline mention selects the actual message recipient after reload and upload",
  );
  check(
    sent.content.includes("**按引用修改代码**") &&
      sent.attachment_ids.length === 1,
    "send preserves formatting and uploaded attachment binding",
  );
  check(
    !(await state()).draft && !(await state()).quote,
    "accepted send clears rich draft and quote",
  );
  await page.reload();
  await page.waitForSelector(".group-message-quote");
  check(
    await page.evaluate(() =>
      document
        .querySelector(".group-message-quote")
        .textContent.includes("我已核对布局。"),
    ),
    "saved message retains visible quoted original after reload",
  );
  await page.fill(editor, "plain");
  await page.click('button[aria-label="引用Mika的消息"]');
  await page.click('button[aria-label="取消引用"]');
  check(
    !(await state()).quote && (await state()).draft === "plain",
    "cancel quote preserves current instruction",
  );
  await page.fill(editor, "");
  await page.click('button[aria-label="提及群成员"]');
  await page.waitForSelector(".inline-mention-picker");
  await page.press(editor, "ArrowDown");
  await page.press(editor, "Tab");
  check(
    (await state()).draft.includes("mention://agent/"),
    "toolbar @ supports keyboard selection",
  );
  await page.fill(editor, "列表内容");
  await page.click('button[aria-label="项目列表"]');
  check(
    (await state()).html.includes("<ul>") &&
      (await state()).draft.includes("- 列表内容"),
    "list toolbar creates semantic rich text and Markdown",
  );
  await page.fill(editor, "斜体内容");
  await page.press(editor, "ControlOrMeta+A");
  await page.click('button[aria-label="斜体"]');
  await page.click('button[aria-label="加粗"]');
  await page.reload();
  await page.waitForSelector(editor);
  check(
    /<(i|em)>/.test((await state()).html) &&
      /<(b|strong)>/.test((await state()).html) &&
      (await state()).draft.includes("***斜体内容***"),
    "combined bold and italic survive reload",
  );
  await page.fill(editor, "");
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("text/plain", "<img src=x onerror=alert(1)>");
    data.setData("text/html", "<img src=x onerror=alert(1)>");
    document.querySelector(".group-rich-editor").dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      }),
    );
  });
  check(
    !(await state()).html.includes("<img") &&
      (await state()).draft.includes("<img src=x"),
    "HTML paste becomes literal text, not executable markup",
  );
  await page.fill(editor, "中文输入");
  await page.evaluate(() =>
    document.querySelector(".group-rich-editor").dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
        isComposing: true,
      }),
    ),
  );
  check(
    (await posts()).length === count + 1,
    "IME confirmation Enter does not send",
  );
  await page.press(editor, "Shift+Enter");
  await page.keyboard.insertText("第二行");
  check(
    (await state()).draft.includes("\n第二行"),
    "Shift+Enter inserts a line break",
  );
  await page.click('button[aria-label="引用Mika的消息"]');
  await page.setInputFiles(".issue-group-room input[type=file]", [upload]);
  await page.waitForSelector(".group-pending-file img");
  const layouts = [];
  for (const width of [360, 375, 760, 1280]) {
    await page.cdp("Emulation.setDeviceMetricsOverride", {
      width,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await page.evaluate(() =>
      document.querySelector(".group-rich-editor").focus(),
    );
    const layout = await page.evaluate(() => {
      const w = innerWidth,
        nodes = [
          ".group-rich-editor",
          ".group-draft-quote",
          ".group-pending-file",
          ".composer-footer .button",
        ].map((s) => document.querySelector(s).getBoundingClientRect());
      return {
        width: w,
        overflow: document.documentElement.scrollWidth > w,
        controlsInside: nodes.every(
          (r) =>
            r.left >= 0 &&
            r.right <= w &&
            r.top >= 0 &&
            r.bottom <= innerHeight,
        ),
      };
    });
    check(
      !layout.overflow && layout.controlsInside,
      `composer with quote and image fits ${width}px`,
    );
    layouts.push(layout);
    if (width === 375 || width === 1280)
      await page.screenshot({ path: `${output}/rich-composer-${width}.png` });
  }
  return { checks, layouts, sent };
}
