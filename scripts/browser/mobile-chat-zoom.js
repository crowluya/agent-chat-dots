// Fresh mobile Playwright page with chat-navigation-fixture.mjs --rich-composer --chat-completion.
async (page) => {
  await page.setViewportSize({ width: 412, height: 740 });
  await page.goto(
    "http://127.0.0.1:4485/#/chat/direct/33333333-3333-4333-8333-333333333333",
  );
  const editor = page.locator(".direct-chat-room .group-rich-editor");
  await editor.tap();
  // Reproduce a small zoom, horizontal pan, keyboard opening and reset.
  const resize = async (width, height, offsetLeft, offsetTop) => {
    await page.evaluate(
      async (metrics) => {
        for (const [key, value] of Object.entries(metrics)) {
          Object.defineProperty(visualViewport, key, {
            configurable: true,
            value,
          });
        }
        visualViewport.dispatchEvent(new Event("resize"));
        await new Promise(requestAnimationFrame);
      },
      { width, height, offsetLeft, offsetTop, scale: 412 / width },
    );
    const clipped = await page.locator(".direct-chat-room").evaluate((room) => {
      const v = visualViewport;
      const controls = room.querySelectorAll(
        ".composer-wrap, .composer-tools > button, .group-rich-editor, .direct-composer-footer button, .chat-message-rail",
      );
      return [...controls]
        .filter((item) => {
          const r = item.getBoundingClientRect();
          return (
            r.width &&
            (r.left < v.offsetLeft - 1 ||
              r.top < v.offsetTop - 1 ||
              r.right > v.offsetLeft + v.width + 1 ||
              r.bottom > v.offsetTop + v.height + 1)
          );
        })
        .map((item) => item.className);
    });
    if (clipped.length)
      throw Error("Clipped chat controls: " + clipped.join(", "));
  };
  await resize(392.38, 704.76, 9.8, 0);
  const draft = "测试手机样式";
  await editor.fill(draft);
  await page.locator(".direct-composer-footer button").waitFor();
  await resize(392.38, 704.76, 9.8, 0);
  await resize(392.38, 315.5, 15.5, 43.5);
  await resize(412, 740, 0, 0);
  if ((await editor.innerText()) !== draft)
    throw Error("Draft changed on zoom");
};
