// Isolated author checks, using the caller's single ego TaskSpace and fixture.
export async function verifyMediaLayout({ page, output }) {
  const cases = [];
  for (const width of [375, 760, 1280])
    for (const kind of ["direct", "groups"]) {
      await page.evaluate(
        ({ width, kind }) => {
          document.getElementById("media-layout")?.remove();
          const frame = document.createElement("iframe");
          frame.id = "media-layout";
          frame.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:812px;z-index:99999;border:0;background:white`;
          frame.src = `/#/chat/${kind}/${kind === "direct" ? "33333333-3333-4333-8333-333333333333" : "44444444-4444-4444-8444-444444444444"}`;
          document.body.append(frame);
        },
        { width, kind },
      );
      await page.waitForFunction(
        () =>
          document
            .getElementById("media-layout")
            ?.contentDocument.querySelectorAll(".file-card").length > 0,
        undefined,
        { timeout: 10000 },
      );
      for (const media of ["video", "audio"]) {
        await page.evaluate((media) => {
          const d = document.getElementById("media-layout").contentDocument;
          [...d.querySelectorAll(".file-card")]
            .find((e) =>
              e.textContent.includes(
                media === "video" ? "preview.webm" : "preview.wav",
              ),
            )
            .click();
        }, media);
        await page.waitForFunction(
          (media) =>
            document
              .getElementById("media-layout")
              ?.contentDocument.querySelector(media)?.readyState >= 1,
          media,
          { timeout: 10000 },
        );
        const result = await page.evaluate(
          ({ kind, media }) => {
            const f = document.getElementById("media-layout"),
              d = f.contentDocument,
              w = f.contentWindow,
              p = d.querySelector(media),
              r = p.getBoundingClientRect(),
              dialog = d.querySelector("dialog");
            return {
              kind,
              media,
              width: w.innerWidth,
              duration: p.duration,
              pageOverflow: d.documentElement.scrollWidth > w.innerWidth,
              dialogOverflow: dialog.scrollWidth > dialog.clientWidth + 1,
              playerLeft: r.left,
              playerRight: r.right,
              playerWidth: r.width,
              controls: p.controls,
              working: d
                .querySelector(".chat-header")
                ?.classList.contains("is-working"),
              workLabelVisible: (() => {
                const e = d.querySelector(".chat-header .chat-work-status"),
                  b = e?.getBoundingClientRect();
                return !!b && b.left >= 0 && b.right <= w.innerWidth;
              })(),
            };
          },
          { kind, media },
        );
        if (
          result.pageOverflow ||
          result.dialogOverflow ||
          result.playerLeft < 0 ||
          result.playerRight > width + 1 ||
          !result.controls ||
          !result.duration ||
          !result.working ||
          !result.workLabelVisible
        )
          throw Error(JSON.stringify(result));
        cases.push(result);
        await page.evaluate(() =>
          document
            .getElementById("media-layout")
            .contentDocument.querySelector('button[aria-label="关闭弹窗"]')
            .click(),
        );
      }
    }
  await page.evaluate(() => document.getElementById("media-layout")?.remove());
  const fs = await import("node:fs/promises");
  await fs.writeFile(
    output,
    JSON.stringify(
      {
        method:
          "Author isolated responsive DOM and playable synthetic WebM/WAV checks, not screenshot or independent QA",
        cases,
      },
      null,
      2,
    ),
  );
  return cases;
}
