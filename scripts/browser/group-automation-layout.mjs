// Run against mobile-fixture-server --dist .local/automation-preview-dist,
// with the direct queue fixture enabled. Reuse the caller's ego TaskSpace.
export async function verifyAutomationLayout({ page, output }) {
  const results = [];
  for (const width of [375, 760, 1280])
    for (const kind of ["groups", "direct"]) {
      const id =
        kind === "groups"
          ? "44444444-4444-4444-8444-444444444444"
          : "33333333-3333-4333-8333-333333333333";
      await page.evaluate(
        ({ width, kind, id }) => {
          document.getElementById("automation-layout")?.remove();
          const f = document.createElement("iframe");
          f.id = "automation-layout";
          f.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:812px;z-index:99999;border:0;background:white`;
          f.src = `http://127.0.0.1:4484/#/chat/${kind}/${id}`;
          document.body.append(f);
        },
        { width, kind, id },
      );
      await page.waitForFunction((kind) => {
        const d = document.getElementById("automation-layout")?.contentDocument;
        return kind === "groups"
          ? d?.querySelector(".group-record-menu")
          : d?.querySelector(".queued-message");
      }, kind);
      if (kind === "groups") {
        await page.evaluate(() => {
          const d =
            document.getElementById("automation-layout").contentDocument;
          d.querySelector(".group-record-menu>summary").click();
          [...d.querySelectorAll(".group-record-popover button")]
            .find((e) => e.textContent.includes("群自动化"))
            .click();
        });
        await page.waitForFunction(
          () =>
            document
              .getElementById("automation-layout")
              .contentDocument.querySelectorAll(".group-automation-option")
              .length === 2,
        );
      }
      const result = await page.evaluate((kind) => {
        const f = document.getElementById("automation-layout"),
          d = f.contentDocument,
          w = f.contentWindow,
          e = d.querySelector(kind === "groups" ? "dialog" : ".queued-message"),
          r = e.getBoundingClientRect();
        return {
          kind,
          width: w.innerWidth,
          pageOverflow: d.documentElement.scrollWidth > w.innerWidth,
          contentOverflow: e.scrollWidth > e.clientWidth + 1,
          left: r.left,
          right: r.right,
          controls: [
            ...e.querySelectorAll(kind === "groups" ? "label" : "button"),
          ].map((e) => {
            const b = e.getBoundingClientRect();
            return { width: b.width, height: b.height };
          }),
        };
      }, kind);
      if (
        result.pageOverflow ||
        result.contentOverflow ||
        result.left < 0 ||
        result.right > width + 1 ||
        (width <= 760 && result.controls.some((c) => c.height < 44))
      )
        throw Error(JSON.stringify(result));
      results.push(result);
    }
  await page.evaluate(() =>
    document.getElementById("automation-layout")?.remove(),
  );
  const fs = await import("node:fs/promises");
  await fs.writeFile(
    output,
    JSON.stringify(
      {
        method:
          "Author isolated responsive DOM checks; no screenshot acceptance",
        results,
      },
      null,
      2,
    ),
  );
  return results;
}
