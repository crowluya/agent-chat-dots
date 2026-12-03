export async function verifyRuntimeReading({ page, output }) {
  const fs = await import("node:fs");
  const evidence = JSON.parse(fs.readFileSync(output, "utf8"));
  const check = (ok, label) => {
    if (!ok) throw Error(label);
    evidence.checks.push(label);
    fs.writeFileSync(output, JSON.stringify(evidence, null, 2) + "\n");
    console.log("PASS", label);
  };
  const file = (name) => page.click(`.runtime-files-entry:has-text("${name}")`);
  const restore = (s, p) =>
    page.waitForFunction(
      ({ s, p }) => {
        const e = document.querySelector(s);
        return (
          e &&
          Math.abs(e.scrollTop - p.y) < 4 &&
          Math.abs(e.scrollLeft - p.x) < 4
        );
      },
      { s, p },
    );
  const pos = (s) =>
    page.evaluate((s) => {
      const e = document.querySelector(s);
      return { x: e.scrollLeft, y: e.scrollTop };
    }, s);
  const wheel = async (s, x, y) => {
    const p = await page.evaluate((s) => {
      const r = document.querySelector(s).getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, s);
    await page.mouse.move(p.x, p.y);
    await page.mouse.wheel(x, y);
    await page.evaluate(
      (s) =>
        new Promise((resolve) => {
          let old = "",
            stable = 0,
            count = 0;
          const tick = () => {
            const e = document.querySelector(s),
              v = `${e.scrollLeft}:${e.scrollTop}`;
            stable = v === old ? stable + 1 : 0;
            old = v;
            if (stable >= 5 || count++ > 120) resolve(true);
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
      s,
    );
  };
  await file("project");
  await page.waitForSelector('.runtime-files-entry:has-text("README.md")');
  await file("README.md");
  await page.waitForSelector(".runtime-files-markdown h2");
  await wheel(".runtime-files-markdown", 0, 1500);
  const md = await pos(".runtime-files-markdown");
  check(
    md.y > 600,
    "real computer-file Markdown scrolls through an authorized temporary file",
  );
  await file("other.md");
  await page.waitForSelector(".runtime-files-markdown h2");
  check(
    (await pos(".runtime-files-markdown")).y === 0,
    "another computer file has an independent position",
  );
  await file("README.md");
  await restore(".runtime-files-markdown", md);
  check(
    true,
    "switching computer files restores the previous Markdown position",
  );
  await page.click('.runtime-files-tabs button:has-text("Source")');
  await page.waitForSelector(".runtime-files-source");
  await wheel(".runtime-files-source", 300, 800);
  const source = await pos(".runtime-files-source");
  check(
    source.y > 300 && source.x > 100,
    "computer-file source view records both scroll axes",
  );
  await file("other.md");
  await page.waitForSelector(".runtime-files-markdown h2");
  await file("README.md");
  await restore(".runtime-files-source", source);
  check(true, "computer-file source mode and position restore independently");
  await page.click('button[aria-label="Close files"]');
  await page.click(".nav-items button >> nth=2");
  await page.waitForSelector(".runtime-files-tree");
  await file("project");
  await page.waitForSelector('.runtime-files-entry:has-text("README.md")');
  await file("README.md");
  await restore(".runtime-files-source", source);
  check(
    true,
    "closing and reopening the file explorer preserves the selected file reading state",
  );
  await page.reload();
  await page.waitForSelector(".runtime-files-tree");
  await file("project");
  await page.waitForSelector('.runtime-files-entry:has-text("README.md")');
  await file("README.md");
  await restore(".runtime-files-source", source);
  check(true, "computer-file reading state survives a document reload");
  await page.click('.runtime-files-tabs button:has-text("Preview")');
  await restore(".runtime-files-markdown", md);
  check(
    true,
    "computer-file preview and source positions remain separate after reload",
  );
  await fetch("http://127.0.0.1:4488/shorten");
  await page.click('button[aria-label="Refresh preview"]');
  await page.waitForSelector(".runtime-files-markdown h1");
  check(
    (await pos(".runtime-files-markdown")).y === 0 &&
      (await page.evaluate(() =>
        document
          .querySelector(".runtime-files-markdown")
          .textContent.includes("Changed file"),
      )),
    "changed file versions discard stale reading coordinates and revalidate actual contents",
  );
  evidence.runtimePositions = { markdown: md, source };
  fs.writeFileSync(output, JSON.stringify(evidence, null, 2) + "\n");
  return { checks: evidence.checks.length };
}
