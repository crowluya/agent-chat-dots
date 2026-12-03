// Author UI checks against mobile-fixture-server.mjs; no real Agent execution.
export async function verifyAvatarBeam({ page }) {
  const cases = [];
  for (const width of [375, 760, 1280]) {
    for (const kind of ["direct", "groups"]) {
      await page.evaluate(
        ({ width, kind }) => {
          document.getElementById("avatar-beam-check")?.remove();
          const frame = document.createElement("iframe");
          frame.id = "avatar-beam-check";
          frame.style.cssText = `position:fixed;inset:0;width:${width}px;height:812px;z-index:99999;border:0;background:white`;
          frame.src = `/#/chat/${kind}/${kind === "direct" ? "33333333-3333-4333-8333-333333333333" : "44444444-4444-4444-8444-444444444444"}`;
          document.body.append(frame);
        },
        { width, kind },
      );
      await page.waitForFunction(
        () =>
          document
            .getElementById("avatar-beam-check")
            ?.contentDocument.querySelector(
              ".chat-header.is-working > .avatar",
            ),
        undefined,
        { timeout: 10000 },
      );
      if (kind === "direct")
        await page.waitForFunction(
          () =>
            document
              .getElementById("avatar-beam-check")
              ?.contentDocument.querySelector(".tool-border-beam > i"),
          undefined,
          { timeout: 10000 },
        );
      const result = await page.evaluate(
        ({ width, kind }) => {
          const frame = document.getElementById("avatar-beam-check"),
            d = frame.contentDocument,
            w = frame.contentWindow;
          const header = d.querySelector(".chat-header");
          const avatars = [...d.querySelectorAll(".is-working > .avatar")];
          const rings = avatars
            .filter((avatar) => avatar.offsetWidth > 0)
            .map((avatar) => {
              const rim = w.getComputedStyle(avatar, "::after");
              const animation = avatar
                .getAnimations({ subtree: true })
                .find((a) => a.animationName === "activity-orbit");
              if (animation) {
                animation.pause();
                animation.currentTime = 800;
              }
              const start = w
                .getComputedStyle(avatar, "::after")
                .getPropertyValue("--activity-angle");
              if (animation) animation.currentTime = 1600;
              const end = w
                .getComputedStyle(avatar, "::after")
                .getPropertyValue("--activity-angle");
              return {
                animation: rim.animationName,
                moves: start !== end,
                rimWidth: parseFloat(rim.width),
                avatarWidth: avatar.offsetWidth,
                radius: rim.borderRadius,
                pointerEvents: rim.pointerEvents,
                mask: rim.maskComposite,
              };
            });
          return {
            width,
            kind,
            rings,
            fullContainerRims: [
              ...d.querySelectorAll(
                ".conversation.is-working, .chat-header.is-working",
              ),
            ].some((e) => w.getComputedStyle(e, "::after").content !== "none"),
            toolAnimation: d.querySelector(".tool-border-beam > i")
              ? w.getComputedStyle(d.querySelector(".tool-border-beam > i"))
                  .animationName
              : null,
            pageOverflow: d.documentElement.scrollWidth > width,
            headerVisible: header.getBoundingClientRect().width > 0,
          };
        },
        { width, kind },
      );
      if (
        !result.rings.length ||
        result.fullContainerRims ||
        result.pageOverflow ||
        !result.headerVisible ||
        result.rings.some(
          (r) =>
            r.animation !== "activity-orbit" ||
            !r.moves ||
            r.rimWidth > r.avatarWidth ||
            r.pointerEvents !== "none",
        ) ||
        (kind === "direct" && result.toolAnimation !== "tool-edge-sweep")
      )
        throw Error(JSON.stringify(result));
      cases.push(result);
    }
  }
  await page.evaluate(() =>
    document.getElementById("avatar-beam-check")?.remove(),
  );
  return cases;
}
