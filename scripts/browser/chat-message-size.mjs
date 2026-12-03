// Use the isolated fixture, long=1, phase=2, and one existing ego task space.
export async function verifyChatMessageSize({ page, output }) {
  const results = [];
  for (const width of [320, 375, 760, 1024, 1280, 1900]) {
    for (const kind of ["direct", "groups"]) {
      const id =
        kind === "direct"
          ? "33333333-3333-4333-8333-333333333333"
          : "44444444-4444-4444-8444-444444444444";
      await page.evaluate(
        ({ width, kind, id }) => {
          document.getElementById("chat-size-fixture")?.remove();
          const frame = document.createElement("iframe");
          frame.id = "chat-size-fixture";
          frame.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:900px;z-index:99999;border:0;background:white`;
          frame.src = `http://127.0.0.1:4484/#/chat/${kind}/${id}`;
          document.body.append(frame);
        },
        { width, kind, id },
      );
      await page.waitForFunction(() => {
        const d = document.getElementById("chat-size-fixture")?.contentDocument;
        return (
          d &&
          [...d.querySelectorAll(".native-chat-reply .bubble")].some((e) =>
            e.textContent.includes("长篇回复结束标记"),
          ) &&
          d.querySelector(".tool-activity")
        );
      });
      await page.evaluate(() => {
        const d = document.getElementById("chat-size-fixture").contentDocument;
        const card = [...d.querySelectorAll(".tool-activity")].at(-1);
        if (!card.classList.contains("has-tool-window"))
          card.querySelector("button").click();
      });
      await page.waitForFunction(() =>
        document
          .getElementById("chat-size-fixture")
          .contentDocument.querySelector(
            ".tool-size-handle[aria-label=工具卡片宽度]",
          ),
      );
      const result = await page.evaluate(async () => {
        const f = document.getElementById("chat-size-fixture"),
          d = f.contentDocument,
          w = f.contentWindow;
        const card = [
          ...d.querySelectorAll(".tool-activity.has-tool-window"),
        ].at(-1);
        const bubble = [
          ...d.querySelectorAll(".native-chat-reply .bubble"),
        ].find((e) => e.textContent.includes("长篇回复结束标记"));
        const handle = card.querySelector("[aria-label=工具卡片宽度]"),
          height = card.querySelector("[aria-label=工具记录高度]");
        const before = bubble.getBoundingClientRect().width;
        handle.dispatchEvent(
          new w.KeyboardEvent("keydown", { key: "End", bubbles: true }),
        );
        height.dispatchEvent(
          new w.KeyboardEvent("keydown", { key: "End", bubbles: true }),
        );
        await new Promise((r) =>
          w.requestAnimationFrame(() => w.requestAnimationFrame(r)),
        );
        const max = card.getBoundingClientRect().width,
          maxHeight = card
            .querySelector(".tool-command-window")
            .getBoundingClientRect().height;
        handle.dispatchEvent(
          new w.KeyboardEvent("keydown", { key: "Home", bubbles: true }),
        );
        height.dispatchEvent(
          new w.KeyboardEvent("keydown", { key: "Home", bubbles: true }),
        );
        await new Promise((r) =>
          w.requestAnimationFrame(() => w.requestAnimationFrame(r)),
        );
        return {
          viewport: w.innerWidth,
          row: card.closest(".message").getBoundingClientRect().width,
          bubble: before,
          bubbleAfter: bubble.getBoundingClientRect().width,
          bubbleHeight: bubble.getBoundingClientRect().height,
          paragraphs: bubble.querySelectorAll("p").length,
          bubbleMaxHeight: w.getComputedStyle(bubble).maxHeight,
          bubbleOverflow: w.getComputedStyle(bubble).overflowY,
          maxTool: max,
          minTool: card.getBoundingClientRect().width,
          maxAllowed: +handle.getAttribute("aria-valuemax"),
          minAllowed: +handle.getAttribute("aria-valuemin"),
          maxHeight,
          minHeight: card
            .querySelector(".tool-command-window")
            .getBoundingClientRect().height,
          pageOverflow: d.documentElement.scrollWidth > w.innerWidth,
          messagesOverflow:
            d.querySelector(".messages").scrollWidth >
            d.querySelector(".messages").clientWidth + 1,
        };
      });
      if (
        Math.abs(result.maxTool - result.bubble) > 1 ||
        Math.abs(result.bubble - result.bubbleAfter) > 1 ||
        Math.abs(result.maxTool - result.maxAllowed) > 1 ||
        Math.abs(result.minTool - result.minAllowed) > 1 ||
        result.minHeight !== 80 ||
        result.bubbleMaxHeight !== "none" ||
        result.bubbleOverflow !== "visible" ||
        result.paragraphs < 24 ||
        result.pageOverflow ||
        result.messagesOverflow
      )
        throw Error(JSON.stringify({ kind, width, ...result }));
      results.push({ kind, ...result });
    }
  }
  await page.evaluate(() =>
    document.getElementById("chat-size-fixture")?.remove(),
  );
  const fs = await import("node:fs/promises");
  await fs.writeFile(
    output,
    JSON.stringify(
      {
        method:
          "Author isolated DOM geometry and keyboard bounds; physical mouse dragging checked separately",
        results,
      },
      null,
      2,
    ),
  );
  return results;
}
