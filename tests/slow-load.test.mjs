import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createGateway } from "../server/gateway.mjs";
import { acceptsGzip } from "../server/http-response.mjs";
const W = "11111111-1111-4111-8111-111111111111";
const listen = async (s) => {
  await new Promise((resolve) => s.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${s.address().port}`;
};
const stop = async (s) => {
  s.closeAllConnections();
  await new Promise((resolve) => s.close(resolve));
};

test("gzip negotiation respects explicit refusal and identity fallback", () => {
  assert.equal(acceptsGzip("br, gzip;q=0.7"), true);
  assert.equal(acceptsGzip("gzip;q=0, *;q=1"), false);
  assert.equal(acceptsGzip("identity"), false);
});

test("gateway compresses assets and JSON, keeps actor previews small, and rejects incomplete native JSON before headers", async (t) => {
  const calls = [];
  const upstream = createServer((req, res) => {
    calls.push({ url: req.url, actor: req.headers.authorization });
    const send = (data) => {
      const raw = Buffer.from(JSON.stringify(data));
      res.setHeader("Content-Type", "application/json");
      res.end(raw);
    };
    if (req.url === "/api/config") return send({ server_version: "v0.4.29" });
    if (req.url === "/api/me")
      return send({
        id: req.headers.authorization === "Bearer mul_one" ? "one" : "two",
        name: "QA",
      });
    if (req.url === "/api/workspaces") return send([{ id: W, slug: "qa" }]);
    if (req.url.startsWith("/api/issues?status="))
      return send({ issues: [], total: 7 });
    if (req.url.startsWith("/api/issues?"))
      return send({
        issues: [
          {
            identifier: "QA-1",
            title: "Latest issue",
            updated_at: "2026-10-19T00:00:00Z",
          },
        ],
      });
    if (req.url.startsWith("/api/autopilots"))
      return send({
        autopilots: [
          {
            title: "Routine",
            last_run_at: "2026-10-19T00:00:00Z",
            instructions: "private configuration".repeat(2000),
          },
        ],
      });
    if (req.url === "/api/inbox")
      return send([
        {
          title:
            req.headers.authorization === "Bearer mul_one"
              ? "Actor one notification"
              : "Actor two notification",
          created_at: "2026-10-19T00:00:00Z",
          body: "PRIVATE_NOTIFICATION_BODY".repeat(100000),
        },
      ]);
    if (req.url === "/api/inbox/unread-count") return send({ count: 3 });
    if (req.url === "/api/chat/sessions") {
      // Even an upstream that ignores Accept-Encoding must not corrupt JSON length.
      const compressed = gzipSync(
        Buffer.from(
          JSON.stringify({ content: "native accepted message".repeat(1000) }),
        ),
      );
      res.writeHead(201, {
        "Content-Type": "application/json",
        "Content-Encoding": "gzip",
        "Content-Length": compressed.length,
      });
      return res.end(compressed);
    }
    if (req.url === "/api/tasks/bbad/messages") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write('[{"seq":1');
      return setImmediate(() => res.destroy());
    }
    if (req.url === "/api/tasks/bad/messages") {
      res.setHeader("Content-Type", "text/html");
      return res.end("<html>upstream error</html>");
    }
    res.writeHead(404);
    send({ error: "not found" });
  });
  const upstreamURL = await listen(upstream),
    dir = await mkdtemp(path.join(tmpdir(), "chat-slow-load-"));
  await mkdir(path.join(dir, "assets"));
  const script = 'console.log("compressed asset");\n'.repeat(1000);
  await writeFile(path.join(dir, "assets", "test-hash.js"), script);
  await writeFile(path.join(dir, "index.html"), "<html>test</html>");
  const gateway = createGateway({
    upstream: upstreamURL,
    distDir: dir,
    storePath: path.join(dir, "groups.json"),
  });
  const base = await listen(gateway);
  t.after(async () => {
    await stop(gateway);
    await stop(upstream);
    await rm(dir, { recursive: true, force: true });
  });
  const asset = await fetch(base + "/assets/test-hash.js", {
    headers: { "Accept-Encoding": "gzip" },
  });
  assert.equal(asset.headers.get("content-encoding"), "gzip");
  assert.equal(asset.headers.get("vary"), "Accept-Encoding");
  assert.ok(Number(asset.headers.get("content-length")) < script.length / 5);
  assert.equal(await asset.text(), script);
  const identity = await fetch(base + "/assets/test-hash.js", {
    headers: { "Accept-Encoding": "gzip;q=0" },
  });
  assert.equal(identity.headers.get("content-encoding"), null);
  assert.equal(await identity.text(), script);
  const login = async (token) => {
    const r = await fetch(base + "/app/login/pat", {
      method: "POST",
      headers: { "X-Agent-Chat": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    assert.equal(r.status, 200);
    return r.headers.get("set-cookie").split(";")[0];
  };
  const cookie = await login("mul_one"),
    headers = {
      Cookie: cookie,
      "X-Workspace-ID": W,
      "X-Agent-Chat": "1",
      "Content-Type": "application/json",
      "Accept-Encoding": "gzip",
    };
  const previews = await Promise.all([
    fetch(base + "/app/chat-overview", { headers }),
    fetch(base + "/app/chat-overview", { headers }),
  ]);
  const bodies = await Promise.all(previews.map((r) => r.text()));
  assert.equal(bodies[0], bodies[1]);
  assert.ok(Buffer.byteLength(bodies[0]) < 2000);
  assert.ok(!bodies[0].includes("PRIVATE_NOTIFICATION_BODY"));
  assert.ok(!bodies[0].includes("private configuration"));
  assert.equal(calls.filter((c) => c.url === "/api/inbox").length, 1);
  const otherCookie = await login("mul_two");
  const other = await fetch(base + "/app/chat-overview", {
    headers: { ...headers, Cookie: otherCookie },
  }).then((r) => r.text());
  assert.ok(other.includes("Actor two notification"));
  assert.ok(!other.includes("Actor one notification"));
  const accepted = await fetch(base + "/api/chat/sessions", {
    method: "POST",
    headers,
    body: "{}",
  });
  assert.equal(accepted.status, 201);
  assert.equal(accepted.headers.get("content-encoding"), "gzip");
  assert.equal(
    (await accepted.json()).content,
    "native accepted message".repeat(1000),
  );
  assert.equal(calls.filter((c) => c.url === "/api/chat/sessions").length, 1);
  for (const task of ["bbad", "bad"]) {
    const r = await fetch(base + `/api/tasks/${task}/messages`, { headers });
    assert.equal(r.status, 502);
    assert.equal(typeof (await r.json()).error, "string");
  }
});
