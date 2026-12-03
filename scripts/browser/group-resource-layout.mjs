// Use the isolated mobile-fixture-server and an existing ego-browser task.
export async function verifyGroupResourceLayout({ page, output }) {
  const fs = await import("node:fs/promises"),
    results = [];
  for (const [width, height] of [
    [375, 812],
    [760, 900],
    [1280, 900],
  ]) {
    await page.evaluate(
      ({ width, height }) => {
        document.getElementById("resource-layout-test")?.remove();
        const f = document.createElement("iframe");
        f.id = "resource-layout-test";
        f.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${height}px;background:white;border:0;z-index:99999`;
        f.src =
          "http://127.0.0.1:4484/#/chat/groups/44444444-4444-4444-8444-444444444444";
        document.body.append(f);
      },
      { width, height },
    );
    await page.waitForFunction(
      () =>
        !!document
          .getElementById("resource-layout-test")
          ?.contentDocument?.querySelector(".group-record-menu"),
    );
    await page.evaluate(() => {
      const d = document.getElementById("resource-layout-test").contentDocument;
      d.querySelector(".group-record-menu > summary").click();
      [...d.querySelectorAll(".group-record-popover button")]
        .find((e) => e.textContent.includes("群资源设置"))
        .click();
    });
    await page.waitForFunction(
      () =>
        !!document
          .getElementById("resource-layout-test")
          ?.contentDocument?.querySelector(".group-resources-editor"),
    );
    const geometry = await page.evaluate(() => {
      const f = document.getElementById("resource-layout-test"),
        d = f.contentDocument,
        w = f.contentWindow,
        dialog = d.querySelector("dialog"),
        r = dialog.getBoundingClientRect();
      return {
        width: w.innerWidth,
        height: w.innerHeight,
        overflow: d.documentElement.scrollWidth > w.innerWidth,
        dialog: {
          x: r.x,
          right: r.right,
          width: r.width,
          overflow: dialog.scrollWidth > dialog.clientWidth + 1,
        },
        fields: [...d.querySelectorAll("dialog input,dialog select")].map(
          (e) => {
            const b = e.getBoundingClientRect();
            return {
              label: e.getAttribute("aria-label"),
              width: b.width,
              right: b.right,
              height: b.height,
            };
          },
        ),
      };
    });
    if (
      geometry.overflow ||
      geometry.dialog.overflow ||
      geometry.dialog.right > width + 1 ||
      geometry.fields.some((f) => f.right > width + 1 || f.width < 70)
    )
      throw Error(JSON.stringify(geometry));
    results.push(geometry);
  }
  await page.evaluate(() =>
    document.getElementById("resource-layout-test")?.remove(),
  );
  await fs.writeFile(
    output,
    JSON.stringify(
      {
        method: "isolated author DOM layout checks; no screenshot acceptance",
        results,
      },
      null,
      2,
    ),
  );
  return results;
}
