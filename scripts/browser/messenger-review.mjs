// Pass a fresh Playwright Chromium page with scripts/browser/chat-navigation-fixture.mjs
// running against a production build. This test only edits drafts in the local fixture.
import assert from "node:assert/strict";

export async function verifyMessenger(page) {
  const base = "http://127.0.0.1:4485";
  const direct = "/chat/direct/33333333-3333-4333-8333-333333333333";
  const group = "/chat/groups/44444444-4444-4444-8444-444444444444";
  const initial = await (
    await page.request.get(base + "/__qa/navigation")
  ).json();
  const count = (n) => page.request.get(base + "/__qa/navigation?count=" + n);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(base + "/#" + direct);
  const bubble = page.locator(".message.assistant .bubble").last();
  const choice = page.locator(".workspace-choice").first();
  await choice.or(bubble).first().waitFor();
  if (await choice.isVisible()) {
    await choice.click();
    await page
      .locator(".workspace-choice")
      .first()
      .waitFor({ state: "hidden" });
    await page.goto(base + "/#" + direct);
  }
  await bubble.waitFor();
  const nav = page.locator('.nav-items button[aria-current="page"]');
  assert.ok(
    await nav.evaluate((el) => {
      const style = getComputedStyle(el);
      return (
        style.backgroundColor === "rgba(0, 0, 0, 0)" &&
        style.boxShadow === "none" &&
        getComputedStyle(el.querySelector("path")).fill !== "none"
      );
    }),
  );
  assert.equal(
    await page.locator(".chat-sidebar .sidebar-heading button").count(),
    1,
  );
  await bubble.click({ button: "right" });
  await page.locator(".chat-action-list button").last().click();
  await page
    .locator(".forward-targets button")
    .filter({ hasText: "协作群" })
    .first()
    .click();
  await page.waitForURL(base + "/#" + group);
  await page.locator(".forward-draft button").first().click();
  await page.waitForFunction(() =>
    document.querySelector(".group-rich-editor")?.innerText.includes("回复"),
  );
  await bubble.click({ button: "right" });
  await page.locator(".chat-action-list button").nth(1).click();
  await page.locator(".group-draft-quote").waitFor();
  await page.reload();
  await page.locator('[data-group-seq="' + initial.count + '"]').waitFor();
  const list = page.locator(".messages");
  await list.evaluate(
    (el) => (el.scrollTop = el.scrollHeight - el.clientHeight - 1200),
  );
  const jump = page.locator(".chat-jump-latest");
  await jump.waitFor();
  try {
    await count(initial.count + 3);
    await page.locator(".group-record-menu summary").click();
    await page.getByText("同步聊天记录", { exact: true }).click();
    await jump.filter({ hasText: "3 条新消息" }).waitFor();
    await jump.click();
    await jump.waitFor({ state: "hidden" });
  } finally {
    await count(initial.count);
  }
}

// Test posts go only to the isolated loopback fixture, never to a real group.
export async function verifyChatThemes(page) {
  const direct =
    "http://127.0.0.1:4485/#/chat/direct/33333333-3333-4333-8333-333333333333";
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(direct);
  const choice = page.locator(".workspace-choice").first();
  const editor = page.locator(".group-rich-editor").first();
  await choice.or(editor).first().waitFor();
  if (await choice.isVisible()) {
    await choice.click();
    await choice.waitFor({ state: "hidden" });
    await page.goto(direct);
  }
  const draft = "未发送的草稿";
  await editor.fill(draft);
  const setTheme = async (name) => {
    await page
      .locator(".nav-bottom button:has(.navigation-glyph)")
      .last()
      .click();
    const swatch = page.locator(".theme-swatch-" + name);
    if (!(await swatch.isVisible()))
      await page
        .locator(".account-settings .preference-row")
        .filter({ has: swatch })
        .locator("summary")
        .click();
    await swatch.click();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("html").getAttribute("data-theme"), name);
    assert.equal(await editor.innerText(), draft);
  };
  await setTheme("qq");
  const [photo] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator(".quick-photo").click(),
  ]);
  assert.equal(await photo.element().getAttribute("accept"), "image/*");
  await photo.setFiles([]);
  await setTheme("whatsapp");
  assert.equal(await page.locator(".quick-photo").count(), 0);
  const bubble = page.locator(".message.assistant .bubble").last();
  await bubble.locator(".bubble-clock").waitFor();
  await bubble.hover();
  await page.locator(".message.assistant .quick-reply").last().click();
  await page.waitForFunction((draft) => {
    const text = document.querySelector(".group-rich-editor").innerText;
    return text.includes(draft) && text.includes(">");
  }, draft);
  await editor.fill(draft);
  await setTheme("wechat");
  assert.equal(
    await page.locator(".bubble-clock,.quick-reply,.quick-photo").count(),
    0,
  );
  await setTheme("whatsapp");
  await page.reload();
  await bubble.locator(".bubble-clock").waitFor();
  const closeDrawer = page.locator(".chat-drawer .drawer-title button");
  if (await closeDrawer.isVisible()) await closeDrawer.click();
  await page.setViewportSize({ width: 390, height: 844 });
  await editor.fill(draft);
  await editor.blur();
  const swipe = (dx, dy) =>
    bubble.evaluate(
      (target, [dx, dy]) => {
        const touch = (x, y) =>
          new Touch({ identifier: 1, target, clientX: x, clientY: y });
        const start = touch(65, 200);
        const end = touch(65 + dx, 200 + dy);
        for (const [type, point] of [
          ["touchstart", start],
          ["touchmove", end],
          ["touchend", end],
        ]) {
          target.dispatchEvent(
            new TouchEvent(type, {
              bubbles: true,
              touches: type === "touchend" ? [] : [point],
              changedTouches: [point],
            }),
          );
        }
      },
      [dx, dy],
    );
  await swipe(90, 100);
  await swipe(20, 0);
  assert.equal(await editor.innerText(), draft);
  await swipe(90, 0);
  await page.waitForFunction(() =>
    document.querySelector(".group-rich-editor").innerText.includes(">"),
  );
  await page.locator(".mobile-chat-back").first().click();
  const fab = page.locator(".chat-sidebar .sidebar-heading .icon-button");
  await fab.waitFor();
  const box = await fab.boundingBox();
  const nav = await page.locator(".mobile-bottom-nav").boundingBox();
  assert.ok(box.y + box.height < nav.y);
  await fab.click();
  await page.locator(".new-chat-types").waitFor();
  await page.keyboard.press("Escape");

  const group = "/app/groups/44444444-4444-4444-8444-444444444444";
  const fixture = "http://127.0.0.1:4485";
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(fixture + "/#" + group.replace("/app/", "/chat/"));
  const row = page.locator(".message.assistant[data-message-id]").last();
  const preview = page.locator(".group-draft-quote");
  for (const theme of ["wechat", "qq", "whatsapp"]) {
    await editor.fill(draft);
    await setTheme(theme);
    const id = await row.getAttribute("data-message-id");
    assert.ok(id);
    await row.locator(".group-quote-action").click();
    await preview.waitFor();
    assert.equal(await editor.innerText(), draft);
    await preview.locator("button").click();
    await preview.waitFor({ state: "hidden" });
    await swipe(90, 100);
    assert.equal(await preview.count(), 0);
    await swipe(90, 0);
    await preview.waitFor();
    assert.equal(new URL(page.url()).origin, fixture);
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url() === fixture + group + "/messages" &&
          r.request().method() === "POST",
      ),
      page.locator(".composer-footer .button.primary").click(),
    ]);
    assert.equal(response.status(), 202);
    const sent = response.request().postDataJSON();
    assert.equal(sent.reply_to, id);
    assert.equal(sent.content, draft);
    assert.equal((await response.json()).message.quoted_message.id, id);
    await preview.waitFor({ state: "hidden" });
  }
}
