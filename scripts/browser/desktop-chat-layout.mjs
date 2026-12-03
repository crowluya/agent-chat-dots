// Run with ego-browser's existing task: await verifyDesktopChat({page,output}).
// Requires scripts/browser/mobile-fixture-server.mjs (isolated, no Multica).
export async function verifyDesktopChat({ page, output }) {
  const fs = await import("node:fs/promises");
  const base = "http://127.0.0.1:4484";
  const results = [];
  for (const [width, height] of [
    [375, 812],
    [760, 900],
    [1024, 768],
    [1280, 900],
    [1440, 900],
  ]) {
    for (const [name, route] of [
      ["direct", "/chat/direct/33333333-3333-4333-8333-333333333333"],
      ["group", "/chat/groups/44444444-4444-4444-8444-444444444444"],
    ]) {
      await page.evaluate(
        ({ width, height, route, base }) => {
          document.getElementById("desktop-layout-fixture")?.remove();
          const frame = document.createElement("iframe");
          frame.id = "desktop-layout-fixture";
          frame.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${height}px;z-index:999999;border:0;background:white;`;
          frame.src = `${base}/#${route}`;
          document.body.append(frame);
        },
        { width, height, route, base },
      );
      await page.waitForFunction(
        () =>
          !!document
            .getElementById("desktop-layout-fixture")
            ?.contentDocument?.querySelector(".chat-main .message"),
      );
      const result = await page.evaluate(() => {
        const f = document.getElementById("desktop-layout-fixture"),
          d = f.contentDocument,
          w = f.contentWindow;
        const rect = (selector) => {
          const e = d.querySelector(selector);
          if (!e || w.getComputedStyle(e).display === "none") return null;
          const r = e.getBoundingClientRect();
          return {
            x: r.x,
            y: r.y,
            width: r.width,
            height: r.height,
            bottom: r.bottom,
          };
        };
        return {
          width: w.innerWidth,
          height: w.innerHeight,
          overflow: d.documentElement.scrollWidth > w.innerWidth,
          main: rect(".chat-main"),
          messages: rect(".messages"),
          composer: rect(".composer-wrap"),
          input: rect(".composer textarea"),
          sidebar: rect(".secondary"),
          handles: [
            ...d.querySelectorAll("[role=separator]:not(.tool-size-handle)"),
          ]
            .filter((e) => w.getComputedStyle(e).display !== "none")
            .map((e) => ({
              label: e.getAttribute("aria-label"),
              min: +e.getAttribute("aria-valuemin"),
              max: +e.getAttribute("aria-valuemax"),
              value: +e.getAttribute("aria-valuenow"),
            })),
          body: d.body.innerText.slice(-100),
        };
      });
      if (
        result.overflow ||
        !result.input ||
        result.composer.bottom > height + 1 ||
        result.input.height < 20 ||
        (width < 1024 && result.handles.length)
      )
        throw Error(JSON.stringify({ name, ...result }));
      if (width >= 1024 && result.main.width < 419)
        throw Error(
          `Conversation too narrow: ${JSON.stringify({ name, ...result })}`,
        );
      results.push({ name, ...result });
    }
  }
  await page.evaluate(() =>
    document.getElementById("desktop-layout-fixture")?.remove(),
  );
  await fs.writeFile(
    output,
    JSON.stringify(
      {
        method:
          "Author DOM geometry and responsive checks on isolated contract data; screenshots unavailable",
        results,
      },
      null,
      2,
    ),
  );
  return results;
}
