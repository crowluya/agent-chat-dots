// Isolated browser test, never sends a message to real Agents.
export async function verifyInlineComposer({
  page,
  output,
  screenshot,
  imagePath,
}) {
  const fs = await import("node:fs/promises"),
    checks = [];
  const base = "http://127.0.0.1:4484",
    direct = base + "/#/chat/direct/33333333-3333-4333-8333-333333333333";
  const image = Buffer.from(await fs.readFile(imagePath)).toString("base64");
  const check = (ok, name) => {
    if (!ok) throw Error(name);
    checks.push(name);
    console.log("PASS", name);
  };
  const paste = async (name = "pasted.png", text = "") =>
    page.evaluate(
      ({ image, name, text }) => {
        const bytes = Uint8Array.from(atob(image), (c) => c.charCodeAt(0)),
          data = new DataTransfer();
        data.items.add(new File([bytes], name, { type: "image/png" }));
        if (text) data.setData("text/plain", text);
        document.querySelector(".group-rich-editor").dispatchEvent(
          new ClipboardEvent("paste", {
            bubbles: true,
            cancelable: true,
            clipboardData: data,
          }),
        );
      },
      { image, name, text },
    );
  const ready = () =>
    page.waitForSelector(".group-rich-editor [data-image-id] img");
  await page.goto(direct);
  await page.reload();
  await page.waitForSelector(".group-rich-editor");
  await page.fill(".group-rich-editor", "图片前");
  await page.press(".group-rich-editor", "End");
  await page.fetch("/__qa/inline-composer?delay=800");
  await paste();
  await page.waitForSelector(".group-rich-editor [data-pending-image] img");
  check(
    true,
    "paste immediately shows a local thumbnail while upload is pending",
  );
  await page.keyboard.insertText("图片后");
  await ready();
  check(
    await page.evaluate(() => {
      const el = document.querySelector(".group-rich-editor"),
        image = el.querySelector("[data-image-id]");
      const r = document.createRange();
      r.selectNodeContents(el);
      r.setEndBefore(image);
      const after = document.createRange();
      after.selectNodeContents(el);
      after.setStartAfter(image);
      return r.toString() === "图片前" && after.toString() === "图片后";
    }),
    "direct composer preserves image position while typing during upload",
  );
  await page.hover(".composer-image-content");
  await page.waitForSelector(".composer-image-full", { state: "visible" });
  check(true, "hover displays the full image preview");
  await page.reload();
  await ready();
  check(
    await page.evaluate(() =>
      document
        .querySelector(".group-rich-editor")
        .textContent.includes("图片后"),
    ),
    "direct draft reload preserves uploaded image and text",
  );
  check(
    await page.evaluate(
      () =>
        document
          .querySelector(".direct-composer-footer")
          .getBoundingClientRect().bottom <= innerHeight,
    ),
    "direct send button remains visible with inline images",
  );
  await page.screenshot({ path: screenshot });
  await page.click('button[aria-label="发送消息"]');
  await page.waitForFunction(
    () => !document.querySelector(".group-rich-editor")?.textContent,
  );
  let ops = JSON.parse((await page.fetch("/__qa/operations")).body);
  check(
    ops.nativePosts
      .at(-1)
      .content.match(/^图片前!\[.*\]\(attachment:\/\/.+\)图片后$/) &&
      ops.nativePosts.at(-1).attachment_ids.length === 1,
    "direct send preserves ordered Markdown and native attachment binding",
  );
  await page.waitForSelector(
    ".message.mine .inline-attachment-message .image-attachment",
  );
  check(
    await page.evaluate(() => {
      const last = [...document.querySelectorAll(".message.mine .bubble")].at(
        -1,
      );
      return (
        last?.querySelector(".inline-attachment-message .image-attachment") &&
        last.textContent.includes("图片后")
      );
    }),
    "sent direct message renders the inline image",
  );
  await page.fetch("/__qa/inline-composer?status=500");
  await paste("failed.png");
  await page.waitForFunction(
    () =>
      !document.querySelector("[data-pending-image]") &&
      document.body.textContent.includes("隔离上传失败"),
  );
  check(
    !(await page.evaluate(
      () => !!document.querySelector(".group-rich-editor [data-image-id]"),
    )),
    "failed upload removes the temporary image and shows the error",
  );
  await page.fetch("/__qa/inline-composer");
  await page.fill(".group-rich-editor", "保留文字");
  await page.press(".group-rich-editor", "End");
  await paste("remove.png");
  await ready();
  await page.click(".composer-image-content button");
  await page.waitForFunction(
    () => !document.querySelector(".group-rich-editor [data-image-id]"),
  );
  check(
    await page.evaluate(
      () =>
        document.querySelector(".group-rich-editor").textContent === "保留文字",
    ),
    "removing an image preserves surrounding text",
  );
  await page.click('[data-conversation-kind="group"]');
  await page.waitForSelector(".issue-group-room .group-rich-editor");
  await page.fill(".group-rich-editor", "群聊前");
  await page.press(".group-rich-editor", "End");
  await paste("group.png", "剪贴板文字");
  await ready();
  await page.keyboard.insertText("群聊后");
  await page.reload();
  await ready();
  check(
    await page.evaluate(
      () =>
        document
          .querySelector(".group-rich-editor")
          .textContent.includes("群聊前剪贴板文字") &&
        document
          .querySelector(".group-rich-editor")
          .textContent.includes("群聊后"),
    ),
    "group draft restores inline image, preparation and mixed clipboard text",
  );
  await page.click('button[aria-label="发送群消息"]');
  await page.waitForFunction(
    () => !document.querySelector(".group-rich-editor [data-image-id]"),
  );
  ops = JSON.parse((await page.fetch("/__qa/operations")).body);
  check(
    ops.groupPosts.at(-1).attachment_ids.length === 1 &&
      ops.groupPosts.at(-1).preparation_id &&
      ops.groupPosts.at(-1).content.includes("attachment://"),
    "group send retains preparation and attachment IDs",
  );
  await page.waitForSelector(
    ".issue-group-room .inline-attachment-message .image-attachment",
  );
  check(true, "sent group message renders image at the referenced position");
  await page.fill(".group-rich-editor", "");
  await paste("only.png");
  await ready();
  check(
    await page.evaluate(
      () => !document.querySelector('button[aria-label="发送群消息"]').disabled,
    ),
    "image-only draft remains sendable",
  );
  await page.click(".composer-image-content button");
  await page.waitForFunction(
    () => !document.querySelector(".group-rich-editor [data-image-id]"),
  );
  await page.fill(".group-rich-editor", "@Mi");
  await page.waitForSelector(".inline-mention-picker button");
  await page.press(".group-rich-editor", "Enter");
  check(
    await page.evaluate(() => !!document.querySelector(".composer-mention")),
    "rich mention picker still inserts a member without sending",
  );
  await page.fill(".group-rich-editor", "输入法");
  await page.evaluate(() =>
    document.querySelector(".group-rich-editor").dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  check(
    JSON.parse((await page.fetch("/__qa/operations")).body).groupPosts
      .length === ops.groupPosts.length,
    "IME confirmation does not send a message",
  );
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width: 375,
    height: 812,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await page.press(".group-rich-editor", "End");
  await paste("mobile.png");
  await ready();
  check(
    await page.evaluate(() => {
      const r = document
        .querySelector(".composer-inline-image")
        .getBoundingClientRect();
      return (
        r.width > 50 &&
        r.left >= 0 &&
        r.right <= innerWidth &&
        document.documentElement.scrollWidth <= innerWidth
      );
    }),
    "mobile thumbnail stays within the composer viewport",
  );
  await page.cdp("Emulation.clearDeviceMetricsOverride");
  await fs.writeFile(
    output,
    JSON.stringify(
      { checks, passed: checks.length, independentQA: false },
      null,
      2,
    ),
  );
  return checks;
}
