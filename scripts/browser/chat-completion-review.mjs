import assert from "node:assert/strict";
const A = "33333333-3333-4333-8333-333333333333",
  B = "33333333-3333-4333-8333-333333333334",
  G = "44444444-4444-4444-8444-444444444444";
export async function reviewChatCompletion(page) {
  const checks = [];
  const check = (name, ok) => {
    assert.ok(ok, name);
    checks.push(name);
    console.log("PASS", name);
  };
  const qa = async (q = "") =>
    JSON.parse((await page.fetch("/__qa/completion?" + q)).body);
  const open = async (id) => {
    await page.click(
      id === G
        ? `.chat-sidebar button[data-conversation-id="${G}"]`
        : `.chat-sidebar button:has-text("预加载私聊 ${id === A ? 1 : 2}")`,
    );
    await page.waitForSelector(
      `.chat-main[data-chat-room="${id}"] .chat-completion-controls`,
    );
  };
  const fill = (text) => page.fill(".chat-main .group-rich-editor", text);
  const insertBang = () => page.cdp("Input.insertText", { text: "！" });
  const ghost = () =>
    page.waitForSelector(".chat-main [data-completion-ghost]", {
      timeout: 5000,
    });
  const text = () =>
    page.evaluate(() => {
      const e = document
        .querySelector(".chat-main .group-rich-editor")
        .cloneNode(true);
      e.querySelectorAll("[data-completion-ghost]").forEach((n) => n.remove());
      return e.textContent;
    });
  const noGhost = () =>
    page.evaluate(() => !document.querySelector("[data-completion-ghost]"));
  const drafts = () =>
    page.evaluate(() =>
      Object.keys(sessionStorage)
        .filter((k) => k.includes('"live-drafts"') && !k.endsWith(":restores"))
        .flatMap((k) => Object.values(JSON.parse(sessionStorage[k]))),
    );
  await page.goto("http://127.0.0.1:4485/__qa/completion?reset=1");
  await page.goto("http://127.0.0.1:4485/#/chat");
  await page.waitForSelector(".chat-sidebar");
  await open(A);
  // Activate a previous per-conversation opt-out only on this synthetic fixture.
  if (
    await page.evaluate(
      () =>
        document
          .querySelector(".chat-completion-controls button")
          .getAttribute("aria-pressed") === "false",
    )
  )
    await page.click(".chat-completion-controls button");
  await fill("请你");
  await ghost();
  check(
    "ghost text is visible but absent from persisted draft",
    (await text()) === "请你" &&
      (await drafts()).includes("请你") &&
      !(await drafts()).some((t) => t.includes("检查测试结果后合并。")),
  );
  const first = (await qa()).requests.at(-1);
  check(
    "completion sends only the current conversation's recent bounded history",
    first.id === A &&
      first.history.length > 0 &&
      first.history.length <= 12 &&
      first.history.some((m) => m.content.includes(A)) &&
      first.history.every(
        (m) => !m.content.includes(B) && !m.content.includes(G),
      ),
  );
  await page.press(".group-rich-editor", "Tab");
  check(
    "Tab turns the suggestion into real draft text without sending",
    (await text()) === "请你检查测试结果后合并。" &&
      (await drafts()).includes("请你检查测试结果后合并。"),
  );
  await page.press(".group-rich-editor", "ControlOrMeta+z");
  check(
    "accepting a suggestion is one undoable edit",
    (await text()) === "请你",
  );
  await fill("手机输入");
  await ghost();
  await insertBang();
  check(
    "full-width exclamation accepts the ghost from text input without a keydown",
    (await text()) === "手机输入检查测试结果后合并。" &&
      (await drafts()).includes("手机输入检查测试结果后合并。"),
  );
  await page.press(".group-rich-editor", "ControlOrMeta+z");
  check(
    "accepting with punctuation is undoable",
    (await text()) === "手机输入",
  );
  await fill("英文标点");
  await ghost();
  await page.cdp("Input.insertText", { text: "!" });
  check(
    "ASCII exclamation is ordinary punctuation",
    (await text()) === "英文标点!",
  );
  await fill("粘贴标点");
  await ghost();
  await page.evaluate(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "！");
    document.querySelector(".group-rich-editor").dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }),
    );
  });
  check(
    "pasted exclamation stays in the draft",
    (await text()) === "粘贴标点！",
  );
  await fill("再检查");
  await ghost();
  await page.press(".group-rich-editor", "Escape");
  const count = (await qa()).requests.length;
  await page.waitForTimeout(900);
  check(
    "Escape dismisses without editing or immediately requesting it again",
    (await text()) === "再检查" &&
      (await noGhost()) &&
      (await qa()).requests.length === count,
  );
  await insertBang();
  check(
    "full-width exclamation stays in the draft when no suggestion is visible",
    (await text()) === "再检查！",
  );
  await fill("继续");
  await ghost();
  await page.keyboard.type("x");
  check(
    "ordinary typing keeps only user text",
    (await text()) === "继续x" && (await noGhost()),
  );
  await ghost();
  // Simulate copying a selection including ghost DOM, while leaving the OS clipboard alone.
  const copied = await page.evaluate(() => {
    const editor = document.querySelector(".group-rich-editor"),
      s = getSelection(),
      range = document.createRange();
    range.selectNodeContents(editor);
    s.removeAllRanges();
    s.addRange(range);
    const data = new DataTransfer();
    editor.dispatchEvent(
      new ClipboardEvent("copy", {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      }),
    );
    return data.getData("text/plain");
  });
  check("copy excludes the unaccepted ghost", copied === "继续x");
  // Move into the middle: Tab must retain normal navigation semantics.
  await page.evaluate(() => {
    const e = document.querySelector(".group-rich-editor"),
      r = document.createRange(),
      s = getSelection();
    r.setStart(e.firstChild, 1);
    r.collapse(true);
    s.removeAllRanges();
    s.addRange(r);
  });
  await page.waitForFunction(
    () => !document.querySelector("[data-completion-ghost]"),
  );
  await page.press(".group-rich-editor", "Tab");
  check(
    "a middle-of-text caret never accepts a suffix",
    (await text()) === "继续x",
  );
  await fill("新建议");
  await ghost();
  await page.press(".group-rich-editor", "Shift+Tab");
  check("Shift Tab never accepts a suggestion", (await text()) === "新建议");
  await fill("输入法");
  await ghost();
  await page.evaluate(() =>
    document
      .querySelector(".group-rich-editor")
      .dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true, data: "" }),
      ),
  );
  await page.press(".group-rich-editor", "Tab");
  check(
    "IME composition hides ghost and Tab does not insert it",
    (await text()) === "输入法" && (await noGhost()),
  );
  await insertBang();
  check(
    "punctuation typed during IME composition stays literal",
    (await text()) === "输入法！" && (await noGhost()),
  );
  await page.evaluate(() =>
    document
      .querySelector(".group-rich-editor")
      .dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "法" }),
      ),
  );
  await fill("开关");
  await ghost();
  await page.click(".chat-completion-controls button");
  const disabled = (await qa()).requests.length;
  await fill("关闭时继续打字");
  await page.waitForTimeout(900);
  check(
    "the completion switch stops background requests and preserves ordinary input",
    (await qa()).requests.length === disabled &&
      (await text()) === "关闭时继续打字",
  );
  await page.reload();
  await page.waitForSelector(".chat-completion-controls");
  check(
    "completion preference survives reload for this scoped conversation",
    await page.evaluate(
      () =>
        document
          .querySelector(".chat-completion-controls button")
          .getAttribute("aria-pressed") === "false",
    ),
  );
  await page.click(".chat-completion-controls button");
  await fill("等待模型");
  await qa("hold=1&suffix=old-room-suggestion");
  await fill("等待模型返回");
  await page.waitForFunction(
    async () => {
      const s = await fetch("/__qa/completion").then((r) => r.json());
      return s.requests.at(-1)?.prefix === "等待模型返回";
    },
    undefined,
    { timeout: 3000 },
  );
  const row = (await qa()).requests.length - 1;
  await open(B);
  await fill("会话 B 的新内容");
  await qa("release=1&suffix=B-suggestion");
  await ghost();
  check(
    "changing rooms cancels old work and never mixes A's suggestion into B",
    (await page.evaluate(
      () =>
        !document
          .querySelector(".group-rich-editor")
          .textContent.includes("old-room-suggestion"),
    )) && (await qa()).requests[row].cancelled,
  );
  await page.press(".group-rich-editor", "Escape");
  await qa("failure=1");
  await fill("模型暂时失败");
  await page.waitForFunction(
    () =>
      document
        .querySelector('.chat-completion-controls [role="status"]')
        .textContent.includes("unavailable"),
    undefined,
    { timeout: 4000 },
  );
  await page.keyboard.type("仍然可以输入");
  check(
    "provider failure leaves editing and conversation navigation available",
    (await text()).includes("仍然可以输入"),
  );
  await qa("failure=0&suffix=群聊后文");
  await open(G);
  await fill("群聊建议");
  await ghost();
  const group = (await qa()).requests.at(-1);
  await page.evaluate(() =>
    document
      .querySelector(".group-rich-editor")
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Unidentified", bubbles: true }),
      ),
  );
  await insertBang();
  check(
    "group chat accepts punctuation even after an unidentified soft-key event",
    group.kind === "group" &&
      group.id === G &&
      (await text()) === "群聊建议群聊后文",
  );
  await fill("快速");
  const before = (await qa()).requests.length;
  await page.keyboard.type("连续输入不逐字请求");
  await ghost();
  check(
    "rapid input is debounced into one final-prefix request",
    (await qa()).requests.length === before + 1,
  );
  await open(A);
  await fill("只发送已经输入的内容");
  await ghost();
  const posts = JSON.parse((await page.fetch("/__qa/operations")).body)
    .nativePosts.length;
  await page.press(".group-rich-editor", "Enter");
  await page.waitForFunction(
    async (n) =>
      (await fetch("/__qa/operations").then((r) => r.json())).nativePosts
        .length > n,
    posts,
    { timeout: 3000 },
  );
  check(
    "Enter sends only the real text and never an unaccepted ghost",
    JSON.parse((await page.fetch("/__qa/operations")).body).nativePosts.at(-1)
      .content === "只发送已经输入的内容",
  );
  await fill("临时输入");
  await page.press(".group-rich-editor", "ControlOrMeta+a");
  await page.press(".group-rich-editor", "Backspace");
  await ghost();
  check(
    "an empty focused composer predicts a full next message without creating a draft",
    (await text()) === "",
  );
  await page.press(".group-rich-editor", "Tab");
  check(
    "Tab can accept the predicted whole message into an empty composer",
    (await text()) === "群聊后文",
  );
  await open(G);
  await fill("@Mi");
  await page.waitForSelector(".inline-mention-picker");
  await page.press(".group-rich-editor", "Tab");
  check(
    "mention selection keeps priority over AI Tab acceptance",
    await page.evaluate(
      () =>
        !!document.querySelector(".group-rich-editor .composer-mention") &&
        !document.querySelector("[data-completion-ghost]"),
    ),
  );
  return { checks, fixtureOnly: true, independentQA: false };
}
