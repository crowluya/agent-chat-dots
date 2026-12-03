// Run through ego-browser after signing into the app. Pass an existing TaskSpace,
// an absolute output path, and routes for test objects in the selected workspace.
export async function verifyLiveLayout({ task, baseURL, output, cases }) {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const page = task.page("p1");
  const results = [];
  try {
    for (const item of cases) {
      await page.evaluate(
        ({ width, height, route, baseURL }) => {
          document.getElementById("acs-layout-check")?.remove();
          const frame = document.createElement("iframe");
          frame.id = "acs-layout-check";
          frame.title = "Temporary layout verification";
          frame.style.cssText = `position:fixed;left:0;top:0;z-index:999999;width:${width}px;height:${height}px;border:0;background:white;`;
          frame.src = `${baseURL}/#${route}`;
          document.body.append(frame);
        },
        { ...item, baseURL },
      );
      await page.waitForFunction(
        (selector) => {
          const frame = document.getElementById("acs-layout-check");
          const doc = frame?.contentDocument;
          return (
            !!doc?.querySelector(".primary-nav") &&
            !!doc?.querySelector(selector) &&
            !doc.querySelector(".app-loading,.data-loading")
          );
        },
        item.ready,
        { timeout: 20000 },
      );
      const layout = await page.evaluate(() => {
        const frame = document.getElementById("acs-layout-check");
        const doc = frame.contentDocument,
          win = frame.contentWindow;
        const rect = (selector) => {
          const el = doc.querySelector(selector);
          if (!el || win.getComputedStyle(el).display === "none") return null;
          const r = el.getBoundingClientRect();
          return {
            left: Math.round(r.left),
            top: Math.round(r.top),
            width: Math.round(r.width),
            height: Math.round(r.height),
            bottom: Math.round(r.bottom),
          };
        };
        return {
          width: win.innerWidth,
          height: win.innerHeight,
          documentWidth: doc.documentElement.scrollWidth,
          nav: rect(".primary-nav"),
          sidebar: rect(".secondary"),
          main: rect("#main-content"),
          drawer: rect(".chat-drawer"),
          composer: rect(".composer"),
          heading: doc.querySelector("#main-content h1,#main-content h2")
            ?.textContent,
        };
      });
      if (layout.documentWidth > layout.width)
        throw new Error(
          `${item.name}: document overflows ${layout.documentWidth} > ${layout.width}`,
        );
      if (layout.composer && layout.composer.bottom > layout.height + 1)
        throw new Error(`${item.name}: composer is outside viewport`);
      if (item.width <= 520) {
        await page.evaluate(() =>
          document
            .getElementById("acs-layout-check")
            .contentDocument.querySelector(
              'button[aria-label="展开或收起列表"]',
            )
            .click(),
        );
        await page.waitForFunction(
          () =>
            !!document
              .getElementById("acs-layout-check")
              .contentDocument.querySelector(".mobile-list-open"),
          undefined,
          { timeout: 5000 },
        );
        const width = await page.evaluate(() =>
          Math.round(
            document
              .getElementById("acs-layout-check")
              .contentDocument.querySelector(".secondary")
              .getBoundingClientRect().width,
          ),
        );
        if (width <= 0 || width > item.width)
          throw new Error("Mobile conversation list is not usable");
        layout.mobileListWidth = width;
      }
      results.push({
        name: item.name,
        route: item.route,
        status: "pass",
        layout,
      });
    }
    return results;
  } finally {
    await page.evaluate(() =>
      document.getElementById("acs-layout-check")?.remove(),
    );
    await fs.mkdir(path.dirname(output), { recursive: true });
    await fs.writeFile(
      output,
      JSON.stringify(
        {
          observedAt: new Date().toISOString(),
          evidence:
            "Browser DOM and actual iframe viewports; not screenshot or independent visual QA",
          results,
        },
        null,
        2,
      ),
    );
  }
}
