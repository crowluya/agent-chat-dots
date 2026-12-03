import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTO_PREVIEW_BYTES,
  MANUAL_PREVIEW_BYTES,
  fetchPreviewBlob,
  PreviewLoadError,
  type PreviewProgress,
} from "../src/attachment-preview-load.ts";
import type { Attachment } from "../src/api.ts";
const file: Attachment = {
  id: "html",
  filename: "report.html",
  content_type: "text/html",
  size_bytes: AUTO_PREVIEW_BYTES + 1,
};
const signal = () => new AbortController().signal;

test("large text never downloads without a click; manual preview uses authorized original download", async () => {
  let reads = 0;
  const fetcher: typeof fetch = async (url, options) => {
    reads++;
    assert.equal(url, "/api/attachments/html/download");
    assert.equal(
      new Headers(options?.headers).get("x-workspace-id"),
      "workspace",
    );
    assert.equal(
      new Headers(options?.headers).get("x-app-session"),
      "generation",
    );
    return new Response("<h1>ready</h1>");
  };
  await assert.rejects(
    fetchPreviewBlob(file, "workspace", { signal: signal(), fetcher }),
    (e: PreviewLoadError) => e.needsConsent,
  );
  assert.equal(reads, 0);
  const blob = await fetchPreviewBlob(file, "workspace", {
    signal: signal(),
    allowLarge: true,
    generation: "generation",
    fetcher,
  });
  assert.equal(await blob.text(), "<h1>ready</h1>");
  assert.equal(reads, 1);
});

test("progress reports received bytes; missing sizes stay indeterminate until completion", async () => {
  for (const known of [true, false]) {
    const progress: PreviewProgress[] = [];
    const blob = await fetchPreviewBlob({ ...file, size_bytes: 0 }, "w", {
      signal: signal(),
      allowLarge: true,
      onProgress: (p) => progress.push(p),
      fetcher: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("abc"));
              controller.enqueue(new TextEncoder().encode("def"));
              controller.close();
            },
          }),
          { headers: known ? { "content-length": "6" } : {} },
        ),
    });
    assert.equal(await blob.text(), "abcdef");
    assert.equal(progress[0].loaded, 0);
    assert.equal(progress[0].total, known ? 6 : undefined);
    assert.deepEqual(progress.at(-1), { loaded: 6, total: 6 });
    assert.ok(
      progress.every((p, i) => !i || p.loaded >= progress[i - 1].loaded),
    );
  }
});

test("cancel interrupts a blocked read and cancels its stream", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const pending = fetchPreviewBlob(file, "w", {
    signal: controller.signal,
    allowLarge: true,
    fetcher: async () =>
      new Response(
        new ReadableStream({
          start() {
            setTimeout(() => controller.abort(), 5);
          },
          cancel() {
            cancelled = true;
          },
        }),
      ),
  });
  await assert.rejects(pending, { name: "AbortError" });
  assert.ok(cancelled);
});

test("header and actual byte limits stop reads when metadata lies; manual hard limit stays separate", async () => {
  let cancelled = 0;
  for (const header of [true, false]) {
    await assert.rejects(
      fetchPreviewBlob({ ...file, size_bytes: 1 }, "w", {
        signal: signal(),
        fetcher: async () =>
          new Response(
            new ReadableStream({
              pull(controller) {
                controller.enqueue(new Uint8Array(AUTO_PREVIEW_BYTES + 1));
              },
              cancel() {
                cancelled++;
              },
            }),
            {
              headers: header
                ? { "content-length": String(AUTO_PREVIEW_BYTES + 1) }
                : {},
            },
          ),
      }),
      (e: PreviewLoadError) => e.needsConsent,
    );
  }
  assert.equal(cancelled, 2);
  await assert.rejects(
    fetchPreviewBlob({ ...file, size_bytes: MANUAL_PREVIEW_BYTES + 1 }, "w", {
      signal: signal(),
      allowLarge: true,
      fetcher: async () => {
        throw Error("must not fetch");
      },
    }),
    (e: PreviewLoadError) => e.status === 413 && !e.needsConsent,
  );
});

test("denial, truncation and a changed identity never yield preview bytes", async () => {
  let unauthorized = 0;
  for (const status of [401, 403, 404, 410]) {
    await assert.rejects(
      fetchPreviewBlob(file, "w", {
        signal: signal(),
        allowLarge: true,
        onUnauthorized: () => unauthorized++,
        fetcher: async () => new Response("denied", { status }),
      }),
      (e: PreviewLoadError) => e.status === status && !e.needsConsent,
    );
  }
  assert.equal(unauthorized, 1);
  await assert.rejects(
    fetchPreviewBlob(file, "w", {
      signal: signal(),
      allowLarge: true,
      fetcher: async () =>
        new Response("x", { headers: { "content-length": "100" } }),
    }),
    /传输未完成/,
  );
  let identityChanged = false;
  await assert.rejects(
    fetchPreviewBlob(file, "w", {
      signal: signal(),
      allowLarge: true,
      assertCurrent() {
        if (identityChanged) throw Error("identity changed");
      },
      fetcher: async () => {
        identityChanged = true;
        return new Response("private");
      },
    }),
    /identity changed/,
  );
});
