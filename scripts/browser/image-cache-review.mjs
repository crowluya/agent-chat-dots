// Real encoded image data, actual wheel/click actions, isolated HTTP contracts.
export async function verifyImageCache({ page, output, screenshot }) {
  const checks = [],
    imageURLs = [],
    measurements = [];
  const check = (ok, label) => {
    if (!ok) throw Error(label);
    checks.push(label);
    console.log("PASS", label);
  };
  const control = async (q = "") =>
    JSON.parse((await page.fetch("/__qa/image-cache?" + q)).body);
  await control("status=200&target=&metadataDelay=0&originalDelay=3500");
  const baseline = (await control()).reads.length;
  const reads = async (name, kind) =>
    (await control()).reads
      .slice(baseline)
      .filter((r) => r.file === name && (!kind || r.kind === kind));
  const image = () =>
    page.evaluate(() => {
      const e = document.querySelector(".image-attachment img");
      return {
        src: e?.src,
        width: e?.naturalWidth,
        loading: !!document.querySelector(".image-attachment [role=status]"),
      };
    });
  const photo = () =>
    page.waitForFunction(() => {
      const e = document.querySelector(".image-attachment img");
      return e?.complete && e.naturalWidth > 0;
    });
  const full = () =>
    page.waitForFunction(
      () =>
        document.querySelector(".file-preview-image")?.naturalWidth === 1600,
    );
  const close = () => page.click('button[aria-label="Close dialog"]');
  const open = () => page.click(".image-attachment");
  const settled = () =>
    page.waitForFunction(async () => {
      const s = await (await fetch("/__qa/image-cache")).json();
      return s.reads.every((r) => r.complete || r.aborted);
    });
  await page.reload();
  await photo();
  await page.evaluate(() => {
    window.__imageRevocations = [];
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (url) => {
      window.__imageRevocations.push(url);
      revoke(url);
    };
  });
  const scrollRoundTrip = async (name, before) => {
    const count = (await reads(name, "thumbnail")).length;
    await page.evaluate(() => {
      window.__imageFlashes = 0;
      window.__imageObserver?.disconnect();
      window.__imageObserver = new MutationObserver(() => {
        if (document.querySelector(".image-attachment [role=status]"))
          window.__imageFlashes++;
      });
      window.__imageObserver.observe(document.querySelector(".messages"), {
        childList: true,
        subtree: true,
      });
    });
    for (let i = 0; i < 2; i++) {
      const point = await page.evaluate(() => {
        const r = document.querySelector(".messages").getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      await page.mouse.move(point.x, point.y);
      await page.mouse.wheel(0, -100000);
      await page.waitForFunction(
        () =>
          document.querySelector(".attachment-item").getBoundingClientRect()
            .top >
          document.querySelector(".messages").getBoundingClientRect().bottom +
            350,
      );
      await page.mouse.wheel(0, 100000);
      await page.waitForFunction(() => {
        const e = document.querySelector(".image-attachment");
        return (
          e.getBoundingClientRect().top <
          document.querySelector(".messages").getBoundingClientRect().bottom
        );
      });
      await photo();
    }
    const after = await image();
    check(
      after.src === before.src &&
        !after.loading &&
        (await page.evaluate(() => window.__imageFlashes === 0)),
      `${name}: repeated wheel scroll keeps the same image URL without loading flashes`,
    );
    check(
      (await reads(name, "thumbnail")).length === count,
      `${name}: scrolling back performs zero extra thumbnail downloads`,
    );
    await page.evaluate(() => window.__imageObserver.disconnect());
  };
  const firstPreview = async (name, thumb) => {
    await open();
    await page.waitForSelector(".image-preview-loading");
    check(
      await page.evaluate(
        (src) =>
          document.querySelector(".file-preview-image")?.src === src &&
          document.querySelector(".file-preview-image")?.naturalWidth === 320,
        thumb.src,
      ),
      `${name}: first preview immediately displays the existing thumbnail while the original loads`,
    );
    check(
      (await reads(name, "original")).at(-1)?.complete === false,
      `${name}: the visible thumbnail does not wait for the delayed original response`,
    );
    if (screenshot) await page.screenshot({ path: screenshot });
    await full();
    const src = await page.evaluate(
      () => document.querySelector(".file-preview-image").src,
    );
    imageURLs.push(src);
    check(
      src !== thumb.src,
      `${name}: the decoded full-resolution image replaces the thumbnail`,
    );
    await close();
    return src;
  };
  const warmPreview = async (name, src) => {
    const before = (await reads(name, "original")).length;
    await control("metadataDelay=3500");
    await open();
    await full();
    const metadataPending = (await reads(name, "metadata")).some(
      (r) => !r.complete,
    );
    check(
      await page.evaluate(
        (src) =>
          document.querySelector(".file-preview-image")?.src === src &&
          !document.querySelector(".image-preview-loading"),
        src,
      ),
      `${name}: reopening shows the stable cached original without a loading state`,
    );
    check(
      (await reads(name, "original")).length === before && metadataPending,
      `${name}: warm preview displays before authorization validation completes without redownloading original bytes`,
    );
    measurements.push({
      file: name,
      originalDownloads: before,
      warmDisplayedBeforeMetadata: metadataPending,
    });
    await close();
    await settled();
    await control("metadataDelay=0");
  };
  const privateThumb = await image();
  imageURLs.push(privateThumb.src);
  check(
    privateThumb.width === 320 &&
      (await reads("private-photo.png", "thumbnail")).length === 1 &&
      !(await reads("private-photo.png", "original")).length,
    "private chat initially downloads only one thumbnail and no original",
  );
  await scrollRoundTrip("private-photo.png", privateThumb);
  const privateFull = await firstPreview("private-photo.png", privateThumb);
  await warmPreview("private-photo.png", privateFull);
  await page.click(".nav-items button >> nth=1");
  await page.click(".nav-items button >> nth=0");
  await photo();
  check(
    (await image()).src === privateThumb.src &&
      (await reads("private-photo.png", "thumbnail")).length === 1,
    "leaving Chat for Agents and returning preserves the image cache and URL",
  );
  await page.click('[data-conversation-kind="group"]');
  await photo();
  const groupThumb = await image();
  imageURLs.push(groupThumb.src);
  check(
    groupThumb.width === 320 &&
      (await reads("group-photo.png", "thumbnail")).length === 1,
    "group chat independently downloads its thumbnail once",
  );
  await scrollRoundTrip("group-photo.png", groupThumb);
  const groupFull = await firstPreview("group-photo.png", groupThumb);
  await warmPreview("group-photo.png", groupFull);
  await page.click(".nav-items button >> nth=1");
  await page.click(".nav-items button >> nth=0");
  await photo();
  check(
    (await image()).src === groupThumb.src &&
      (await reads("group-photo.png", "thumbnail")).length === 1 &&
      (await reads("group-photo.png", "original")).length === 1,
    "group history remount reuses both thumbnail and original without another blob download",
  );
  await settled();
  await control("status=503&target=group-photo.png");
  await open();
  await page.waitForSelector(".image-preview-error");
  check(
    await page.evaluate(
      (src) =>
        document.querySelector(".file-preview-image")?.src === src &&
        document.querySelector(".file-preview-image")?.naturalWidth === 1600,
      groupFull,
    ),
    "a transient metadata failure keeps the cached original readable",
  );
  await close();
  await control("status=403");
  await open();
  await page.waitForFunction(
    () =>
      !document.querySelector(".file-preview-image") &&
      !document.querySelector(".image-attachment img"),
  );
  check(
    await page.evaluate(() => !!document.querySelector("dialog [role=alert]")),
    "revocation clears both thumbnail and original and shows a real access error",
  );
  await close();
  await control("status=200&target=");
  await page.click('[data-conversation-kind="direct"]');
  await photo();
  check(
    (await image()).src === privateThumb.src,
    "revoking one attachment does not discard another authorized attachment",
  );
  await page.click('button[aria-label="Account and workspace"]');
  await page.waitForSelector('loc=role:button[name="Sign out"]');
  await page.click('loc=role:button[name="Sign out"]');
  await page.waitForSelector(".login-page");
  await page.waitForFunction(
    (urls) => urls.every((url) => window.__imageRevocations.includes(url)),
    imageURLs,
  );
  check(
    true,
    "logout clears the chat UI and revokes every captured thumbnail/original URL",
  );
  const result = {
    checks,
    measurements,
    finalReads: (await control()).reads.slice(baseline),
    fixture: true,
    independentQA: false,
    productionAuthenticatedReplay: false,
  };
  await (
    await import("node:fs/promises")
  ).writeFile(output, JSON.stringify(result, null, 2) + "\n");
  return result;
}
