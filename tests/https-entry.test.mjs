import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { request as httpRequest } from "node:http";
import { createGateway } from "../server/gateway.mjs";

async function app(t, httpsOrigin) {
  const dir = await mkdtemp(path.join(tmpdir(), "acs-https-"));
  await mkdir(path.join(dir, "assets"));
  await writeFile(path.join(dir, "index.html"), "<html>secure entry</html>");
  await writeFile(path.join(dir, "assets/app.js"), "export default 1");
  const server = createGateway({
    distDir: dir,
    storePath: path.join(dir, "groups.json"),
    httpsOrigin,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await server.gatewayClosed;
    await rm(dir, { recursive: true, force: true });
  });
  return (p, options = {}) =>
    new Promise((resolve, reject) => {
      // Node fetch rewrites Host; use a real proxy-style HTTP request here.
      const request = httpRequest(
        `http://127.0.0.1:${server.address().port}${p}`,
        {
          method: options.method || "GET",
          headers: options.headers,
        },
        (response) => {
          const chunks = [];
          response.on("error", reject);
          response.on("data", (chunk) => chunks.push(chunk));
          response.on("end", () =>
            resolve(
              new Response(Buffer.concat(chunks), {
                status: response.statusCode,
                headers: response.headers,
              }),
            ),
          );
        },
      );
      request.on("error", reject);
      request.end(options.body);
    });
}

test("legacy page navigations use the configured HTTPS host; proxy requests do not loop", async (t) => {
  const request = await app(t, "https://desktop.example.test:8444");
  for (const method of ["GET", "HEAD"]) {
    const r = await request("/?view=desktop", {
      method,
      headers: { Host: "untrusted.example" },
    });
    assert.equal(r.status, 302);
    assert.equal(
      r.headers.get("location"),
      "https://desktop.example.test:8444/?view=desktop",
    );
    assert.equal(r.headers.get("cache-control"), "no-store");
  }
  const direct = await request("/", {
    headers: { Host: "desktop.example.test:8444" },
  });
  assert.equal(direct.status, 200);
  assert.equal(direct.headers.get("location"), null);
  assert.equal(await direct.text(), "<html>secure entry</html>");
  const config = await request("/app/config");
  assert.equal(
    (await config.json()).httpsOrigin,
    "https://desktop.example.test:8444",
  );
  assert.equal((await request("/assets/app.js")).status, 200);
  assert.equal((await request("/app/session")).status, 401);
  assert.equal(
    (
      await request("/app/vnc/sessions", {
        method: "POST",
        headers: { "X-Agent-Chat": "1" },
        body: "{}",
      })
    ).status,
    401,
  );
  assert.equal((await request("/", { method: "POST" })).status, 405);
});

test("gateways without an HTTPS entry keep serving their existing pages", async (t) => {
  const request = await app(t);
  assert.equal((await request("/")).status, 200);
  assert.equal(
    (await (await request("/app/config")).json()).httpsOrigin,
    undefined,
  );
});

test("HTTPS entry configuration rejects credentials, paths, queries and insecure schemes", () => {
  for (const httpsOrigin of [
    "http://desktop.example",
    "https://user:secret@desktop.example",
    "https://desktop.example/path",
    "https://desktop.example/?q=1",
    "https://desktop.example/#route",
    "invalid",
  ])
    assert.throws(() => createGateway({ httpsOrigin }));
});
