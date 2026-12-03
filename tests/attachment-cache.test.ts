import { test } from "node:test";
import assert from "node:assert/strict";
import { createAttachmentCache } from "../src/attachment-cache.ts";
import type { Attachment } from "../src/api.ts";
const file: Attachment = {
  id: "image",
  filename: "image.png",
  content_type: "image/png",
  size_bytes: 4,
};

test("thumbnail, modal, and return navigation share bytes, but every warm acquisition checks access", async () => {
  let downloads = 0,
    checks = 0;
  const cache = createAttachmentCache({
    authorize: async (f) => {
      checks++;
      return f;
    },
    download: async () => {
      downloads++;
      return new Blob(["data"]);
    },
  });
  const [a, b] = await Promise.all([
    cache.load(file, true),
    cache.load(file, true),
  ]);
  assert.equal(a, b);
  assert.equal(downloads, 1);
  assert.equal(await cache.load(file, true), a);
  assert.equal(await cache.load(file, true), a);
  assert.equal(downloads, 1);
  assert.equal(checks, 2);
});

test("denied metadata evicts bytes and invalidates all mounted previews; recovery downloads again", async () => {
  let denied = false,
    downloads = 0,
    invalidated = 0;
  const cache = createAttachmentCache({
    authorize: async (f) => {
      if (denied) throw Object.assign(Error("denied"), { status: 403 });
      return f;
    },
    download: async () => {
      downloads++;
      return new Blob(["data"]);
    },
  });
  const off = cache.subscribe(file, true, () => invalidated++);
  await cache.load(file, true);
  denied = true;
  await assert.rejects(cache.load(file, true), /denied/);
  assert.equal(invalidated, 1);
  assert.equal(downloads, 1);
  denied = false;
  await cache.load(file, true);
  assert.equal(downloads, 2);
  off();
  cache.clear();
  assert.equal(invalidated, 1);
});

test("expired, evicted, forced, and changed files are downloaded again within bounded cache size", async () => {
  let time = 0,
    downloads = 0,
    changed = false;
  const cache = createAttachmentCache({
    now: () => time,
    ttl: 100,
    maxBytes: 8,
    maxEntries: 2,
    authorize: async (f) => (changed ? { ...f, size_bytes: 5 } : f),
    download: async () => {
      downloads++;
      return new Blob(["data"]);
    },
  });
  await cache.load(file, true);
  time = 100;
  await cache.load(file, true);
  assert.equal(downloads, 2);
  await cache.load({ ...file, id: "other" }, true);
  await cache.load({ ...file, id: "third" }, true);
  await cache.load(file, true);
  assert.equal(downloads, 5);
  await cache.load(file, true, true);
  assert.equal(downloads, 6);
  changed = true;
  await cache.load(file, true);
  assert.equal(downloads, 7);
});

test("oversized files are usable for this preview without being retained", async () => {
  let calls = 0;
  const cache = createAttachmentCache({
    maxBytes: 3,
    authorize: async (f) => f,
    download: async () => {
      calls++;
      return new Blob(["four"]);
    },
  });
  assert.equal((await cache.load(file, true)).size, 4);
  await cache.load(file, true);
  assert.equal(calls, 2);
});

test("transient authorization failure never exposes cached data and can recover without redownloading", async () => {
  let fail = false,
    downloads = 0;
  const cache = createAttachmentCache({
    authorize: async (f) => {
      if (fail) throw Error("offline");
      return f;
    },
    download: async () => {
      downloads++;
      return new Blob(["data"]);
    },
  });
  await cache.load(file, true);
  fail = true;
  await assert.rejects(cache.load(file, true), /offline/);
  fail = false;
  await cache.load(file, true);
  assert.equal(downloads, 1);
});

test("scope teardown aborts flights and rejects a late read even when a transport ignores abort", async () => {
  let release: (blob: Blob) => void = () => {};
  let signal: AbortSignal;
  const cache = createAttachmentCache({
    authorize: async (f) => f,
    download: async (_f, _image, s) => {
      signal = s;
      return new Promise<Blob>((r) => (release = r));
    },
  });
  const pending = cache.load(file, true);
  cache.clear();
  assert(signal!.aborted);
  release(new Blob(["data"]));
  await assert.rejects(pending, { name: "AbortError" });
  let calls = 0;
  const other = createAttachmentCache({
    authorize: async (f) => f,
    download: async () => {
      calls++;
      return new Blob(["data"]);
    },
  });
  await other.load(file, true);
  assert.equal(calls, 1);
});

test("thumbnail bytes and their stable URLs survive consumer remounts; originals stay distinct and can serve cards", async () => {
  const calls: string[] = [],
    revoked: string[] = [];
  let urls = 0;
  const cache = createAttachmentCache({
    authorize: async (f) => f,
    download: async (_f, _image, _signal, thumbnail) => {
      calls.push(thumbnail ? "thumbnail" : "original");
      return new Blob([thumbnail ? "small" : "full"]);
    },
    createURL: () => `blob:${++urls}`,
    revokeURL: (url) => revoked.push(url),
  });
  await Promise.all([
    cache.load(file, true, false, true),
    cache.load(file, true, false, true),
  ]);
  const thumbnail = cache.imageURL(file, true);
  await cache.load(file, true, false, true);
  assert.equal(cache.imageURL(file, true), thumbnail);
  assert.equal(cache.imageURL(file), undefined);
  await cache.load(file, true);
  const original = cache.imageURL(file);
  assert.notEqual(original, thumbnail);
  await cache.load(file, true);
  assert.equal(cache.imageURL(file), original);
  assert.deepEqual(calls, ["thumbnail", "original"]);
  assert.equal(urls, 2);
  cache.clear();
  assert.deepEqual(new Set(revoked), new Set([thumbnail, original]));
  const fullOnly = createAttachmentCache({
    authorize: async (f) => f,
    download: async () => new Blob(["full"]),
  });
  await fullOnly.load(file, true);
  assert.equal(cache.imageURL(file), undefined);
  assert.equal(
    await fullOnly.load(file, true, false, true),
    await fullOnly.load(file, true),
  );
  assert.equal(fullOnly.imageURL(file, true), fullOnly.imageURL(file));
  fullOnly.clear();
});

test("revoking either representation clears every visible image and aborts a late original", async () => {
  let denied = false,
    release: (blob: Blob) => void = () => {};
  const revoked: string[] = [];
  const cache = createAttachmentCache({
    authorize: async (f) => {
      if (denied) throw Object.assign(Error("denied"), { status: 403 });
      return f;
    },
    download: async (_file, _image, _signal, thumbnail) =>
      thumbnail
        ? new Blob(["small"])
        : new Promise<Blob>((r) => {
            release = r;
          }),
    createURL: () => "blob:thumb",
    revokeURL: (url) => revoked.push(url),
  });
  await cache.load(file, true, false, true);
  cache.imageURL(file, true);
  let invalidations = 0;
  const offThumb = cache.subscribe(file, true, () => invalidations++, true);
  const offFull = cache.subscribe(file, true, () => invalidations++);
  const full = cache.load(file, true);
  denied = true;
  await assert.rejects(cache.load(file, true, false, true), /denied/);
  release(new Blob(["late bytes"]));
  await assert.rejects(full, { name: "AbortError" });
  assert.equal(invalidations, 2);
  assert.equal(cache.imageURL(file, true), undefined);
  assert.equal(cache.imageURL(file), undefined);
  assert.deepEqual(revoked, ["blob:thumb"]);
  offThumb();
  offFull();
  cache.clear();
});

test("expiry and byte eviction release owned image URLs; another cache owner cannot see them", async () => {
  let now = 0,
    urls = 0;
  const revoked: string[] = [];
  const cache = createAttachmentCache({
    authorize: async (f) => f,
    download: async () => new Blob(["four"]),
    now: () => now,
    ttl: 100,
    maxBytes: 4,
    createURL: () => `blob:${++urls}`,
    revokeURL: (url) => revoked.push(url),
  });
  await cache.load(file, true, false, true);
  cache.imageURL(file, true);
  await cache.load({ ...file, id: "other" }, true);
  assert.equal(cache.imageURL(file, true), undefined);
  assert.deepEqual(revoked, ["blob:1"]);
  cache.imageURL({ ...file, id: "other" });
  now = 100;
  assert.equal(cache.imageURL({ ...file, id: "other" }), undefined);
  assert.deepEqual(revoked, ["blob:1", "blob:2"]);
  const next = createAttachmentCache({
    authorize: async (f) => f,
    download: async () => new Blob(["four"]),
  });
  assert.equal(next.imageURL(file), undefined);
});

test("a slow metadata check cannot resurrect an evicted image URL or bypass the cache bound", async () => {
  let gate = false,
    release: (f: Attachment) => void = () => {},
    downloads = 0,
    urls = 0;
  const cache = createAttachmentCache({
    maxEntries: 1,
    authorize: async (f) =>
      gate
        ? new Promise<Attachment>((r) => {
            release = r;
          })
        : f,
    download: async () => {
      downloads++;
      return new Blob(["four"]);
    },
    createURL: () => `blob:${++urls}`,
    revokeURL: () => {},
  });
  await cache.load(file, true);
  const first = cache.imageURL(file);
  gate = true;
  const pending = cache.load(file, true);
  await cache.load({ ...file, id: "other" }, true);
  release(file);
  await pending;
  assert.notEqual(cache.imageURL(file), first);
  assert.equal(cache.imageURL({ ...file, id: "other" }), undefined);
  assert.equal(downloads, 3);
  cache.clear();
});
