import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { randomBytes } from "node:crypto";
import { createGateway } from "../server/gateway.mjs";
const W = "11111111-1111-4111-8111-111111111111",
  F = "66666666-6666-4666-8666-666666666661";
const listen = async (s) => {
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${s.address().port}`;
};
const json = (res, data, status = 200) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
};
async function fixture(t, handle) {
  const upstream = createServer((req, res) => {
    if (req.url === "/api/config")
      return json(res, { server_version: "v0.4.29" });
    if (req.url === "/api/me")
      return json(res, {
        id: req.headers.authorization === "Bearer mul_other" ? "other" : "one",
        name: "QA",
      });
    if (req.url === "/api/workspaces")
      return json(res, [{ id: W, slug: "qa" }]);
    return handle(req, res);
  });
  const dir = await mkdtemp(path.join(tmpdir(), "chat-performance-"));
  const gateway = createGateway({
    upstream: await listen(upstream),
    storePath: path.join(dir, "groups.json"),
  });
  const base = await listen(gateway);
  t.after(async () => {
    gateway.closeAllConnections();
    upstream.closeAllConnections();
    await Promise.all([
      new Promise((r) => gateway.close(r)),
      new Promise((r) => upstream.close(r)),
    ]);
    await rm(dir, { recursive: true, force: true });
  });
  const login = async (token = "mul_one") => {
    const r = await fetch(base + "/app/login/pat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Agent-Chat": "1" },
      body: JSON.stringify({ token }),
    });
    assert.equal(r.status, 200);
    return r.headers.get("set-cookie").split(";")[0];
  };
  return { base, login };
}

test("upload streams to upstream before the client finishes, preserves bytes, and rejects over-limit bodies", async (t) => {
  let firstByte, releaseFirst;
  const received = new Promise((r) => (firstByte = r)),
    released = new Promise((r) => (releaseFirst = r));
  let bytes = 0,
    calls = 0;
  const { base, login } = await fixture(t, async (req, res) => {
    if (req.url === "/api/upload-file") {
      calls++;
      req.on("error", () => {});
      for await (const chunk of req) {
        bytes += chunk.length;
        firstByte();
      }
      return json(res, { id: F, bytes });
    }
    json(res, {}, 404);
  });
  const cookie = await login();
  let done;
  const complete = new Promise((resolve, reject) => {
    const req = request(
      base + "/api/upload-file",
      {
        method: "POST",
        headers: {
          Cookie: cookie,
          "X-Workspace-ID": W,
          "X-Agent-Chat": "1",
          "Content-Type": "multipart/form-data; boundary=test",
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            body: JSON.parse(Buffer.concat(chunks)),
          }),
        );
      },
    );
    req.on("error", reject);
    req.write(Buffer.alloc(8192, 1));
    done = () => req.end(Buffer.alloc(16384, 2));
  });
  await Promise.race([
    received,
    new Promise((_, reject) => {
      const timer = setTimeout(
        () => reject(Error("gateway buffered entire upload")),
        2000,
      );
      timer.unref();
    }),
  ]);
  assert.equal(bytes, 8192);
  done();
  const response = await complete;
  assert.equal(response.status, 200);
  assert.equal(response.body.bytes, 24576);
  assert.equal(calls, 1);
  const oversized = await fetch(base + "/api/upload-file", {
    method: "POST",
    headers: { Cookie: cookie, "X-Workspace-ID": W, "X-Agent-Chat": "1" },
    body: Buffer.alloc(32 * 1024 * 1024 + 1),
  });
  assert.equal(oversized.status, 413);
  assert.equal(calls, 1);
  releaseFirst();
  await released;
});

test("real thumbnails shrink images, isolate actors, and reauthorize cached pixels after revocation", async (t) => {
  const original = await sharp(randomBytes(1600 * 1000 * 3), {
    raw: { width: 1600, height: 1000, channels: 3 },
  })
    .png()
    .toBuffer();
  let downloads = 0,
    metadataReads = 0,
    allowed = true;
  const { base, login } = await fixture(t, (req, res) => {
    if (req.url === `/api/attachments/${F}`) {
      metadataReads++;
      if (!allowed || req.headers.authorization === "Bearer mul_other")
        return json(res, { error: "forbidden" }, 403);
      return json(res, {
        id: F,
        size_bytes: original.length,
        content_type: "image/png",
      });
    }
    if (req.url === `/api/attachments/${F}/download`) {
      downloads++;
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Content-Length": original.length,
      });
      return res.end(original);
    }
    json(res, {}, 404);
  });
  const cookie = await login(),
    headers = { Cookie: cookie, "X-Workspace-ID": W };
  const url = base + `/app/attachments/${F}/thumbnail`;
  assert.equal((await fetch(url)).status, 401);
  const image = await fetch(url, { headers });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("cache-control"), "no-store");
  const pixels = Buffer.from(await image.arrayBuffer()),
    meta = await sharp(pixels).metadata();
  assert(meta.width <= 480 && meta.height <= 360);
  assert(pixels.length < original.length / 10);
  assert.equal((await fetch(url, { headers })).status, 200);
  assert.equal(downloads, 1);
  assert.equal(metadataReads, 2);
  const other = await login("mul_other");
  assert.equal(
    (await fetch(url, { headers: { ...headers, Cookie: other } })).status,
    403,
  );
  allowed = false;
  assert.equal((await fetch(url, { headers })).status, 403);
  assert.equal(downloads, 1);
});

test("streamed size enforcement also rejects chunked uploads with no Content-Length", async (t) => {
  let accepted = 0;
  const { base, login } = await fixture(t, async (req, res) => {
    req.on("error", () => {});
    try {
      for await (const _chunk of req) {
      }
      accepted++;
      json(res, { id: F });
    } catch {
      res.destroy();
    }
  });
  const cookie = await login();
  let remaining = 33;
  const payload = new ReadableStream({
    pull(controller) {
      if (!remaining--) controller.close();
      else controller.enqueue(new Uint8Array(1024 * 1024));
    },
  });
  const result = await fetch(base + "/api/upload-file", {
    method: "POST",
    headers: { Cookie: cookie, "X-Workspace-ID": W, "X-Agent-Chat": "1" },
    body: payload,
    duplex: "half",
  });
  assert.equal(result.status, 413);
  assert.equal(accepted, 0);
});

test("thumbnail decoder rejects mislabeled SVG and oversized pixel dimensions", async () => {
  const { AttachmentThumbnails } =
    await import("../server/attachment-thumbnails.mjs");
  const thumbnails = new AttachmentThumbnails();
  const opts = {
    user: "one",
    workspace: W,
    id: F,
    signal: new AbortController().signal,
  };
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg"><text>not raster</text></svg>',
  );
  await assert.rejects(
    thumbnails.read({
      ...opts,
      metadata: { id: F, size_bytes: svg.length, content_type: "image/png" },
      download: async () => new Response(svg),
    }),
    (error) => error.status === 415,
  );
  const large = await sharp({
    create: { width: 8192, height: 4096, channels: 3, background: "white" },
  })
    .png()
    .toBuffer();
  await assert.rejects(
    thumbnails.read({
      ...opts,
      metadata: { id: F, size_bytes: large.length, content_type: "image/png" },
      download: async () => new Response(large),
    }),
    (error) => error.status === 415,
  );
});

test("gateway bounds concurrent uploads per actor and releases capacity after completion", async (t) => {
  const gates = [];
  let calls = 0;
  const { base, login } = await fixture(t, async (req, res) => {
    for await (const _chunk of req) {
    }
    calls++;
    await new Promise((resolve) => gates.push(resolve));
    json(res, { id: F });
  });
  const cookie = await login(),
    headers = { Cookie: cookie, "X-Workspace-ID": W, "X-Agent-Chat": "1" };
  const one = fetch(base + "/api/upload-file", {
      method: "POST",
      headers,
      body: "one",
    }),
    two = fetch(base + "/api/upload-file", {
      method: "POST",
      headers,
      body: "two",
    });
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 2000;
    const check = () => {
      if (gates.length === 2) resolve();
      else if (Date.now() > deadline) reject(Error("uploads did not start"));
      else setImmediate(check);
    };
    check();
  });
  const blocked = await fetch(base + "/api/upload-file", {
    method: "POST",
    headers,
    body: "three",
  });
  assert.equal(blocked.status, 429);
  assert.equal(calls, 2);
  gates.splice(0).forEach((resolve) => resolve());
  assert.equal((await one).status, 200);
  assert.equal((await two).status, 200);
});

test("large HTML original downloads stream authorized bytes and client cancellation closes upstream", async (t) => {
  const payload = Buffer.from(
    "<h1>large HTML</h1><!--" + "x".repeat(3 * 1024 * 1024) + "-->",
  );
  let allowed = true,
    closed;
  let cancelled = new Promise((r) => {
    closed = r;
  });
  const { base, login } = await fixture(t, (req, res) => {
    if (req.url === `/api/attachments/${F}/download`) {
      if (!allowed || req.headers.authorization !== "Bearer mul_one")
        return json(res, { error: "forbidden" }, 403);
      assert.equal(req.headers["x-workspace-id"], W);
      res.writeHead(200, {
        "Content-Type": "text/html",
        "Content-Length": payload.length,
      });
      res.write(payload.subarray(0, 65536));
      const timer = setTimeout(() => res.end(payload.subarray(65536)), 100);
      res.on("close", () => {
        clearTimeout(timer);
        if (!res.writableFinished) closed();
      });
      return;
    }
    return json(res, {}, 404);
  });
  const cookie = await login(),
    headers = { Cookie: cookie, "X-Workspace-ID": W };
  const endpoint = base + `/api/attachments/${F}/download`;
  assert.equal((await fetch(endpoint)).status, 401);
  const response = await fetch(endpoint, { headers });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), payload);
  const controller = new AbortController();
  const pending = await fetch(endpoint, { headers, signal: controller.signal });
  const reader = pending.body.getReader();
  await reader.read();
  controller.abort();
  await reader.cancel().catch(() => {});
  await Promise.race([
    cancelled,
    new Promise((_, reject) => {
      const timer = setTimeout(
        () => reject(Error("upstream was not cancelled")),
        1500,
      );
      timer.unref();
    }),
  ]);
  allowed = false;
  assert.equal((await fetch(endpoint, { headers })).status, 403);
});
