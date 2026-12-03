import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createGateway } from "../server/gateway.mjs";
const W = "11111111-1111-4111-8111-111111111111",
  F = "66666666-6666-4666-8666-666666666667";
const listen = async (server) => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${server.address().port}`;
};
const stop = async (server) => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
};
test("media streaming preserves ranges and permissions without exposing tokens or buffering whole files", async (t) => {
  const calls = [];
  let denied = false,
    redirect = false,
    membership = true,
    streaming = false,
    releaseStream;
  const native = createServer((req, res) => {
    const json = (status, v) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(v));
    };
    if (req.url === "/api/config")
      return json(200, { server_version: "v0.4.29" });
    if (req.url === "/api/me") return json(200, { id: "media-user" });
    if (req.url === "/api/workspaces")
      return json(200, membership ? [{ id: W }] : []);
    if (req.url === `/api/attachments/${F}/download`) {
      calls.push({
        auth: req.headers.authorization,
        range: req.headers.range,
        workspace: req.headers["x-workspace-id"],
      });
      if (denied) return json(404, { error: "not found" });
      if (redirect) {
        res.writeHead(302, {
          Location: "https://storage.invalid/private-signed-file",
        });
        return res.end();
      }
      const r = req.headers.range;
      if (r === "bytes=100-") {
        res.writeHead(416, { "Content-Range": "bytes */10" });
        return res.end();
      }
      const part = r === "bytes=2-5";
      res.writeHead(part ? 206 : 200, {
        "Content-Type": "video/webm",
        "Content-Disposition": "attachment; filename=movie.webm",
        "Accept-Ranges": "bytes",
        "Content-Length": part ? 4 : 10,
        ...(part ? { "Content-Range": "bytes 2-5/10" } : {}),
      });
      if (streaming) {
        res.write("01234");
        releaseStream = () => res.end("56789");
        return;
      }
      return res.end(part ? "2345" : "0123456789");
    }
    json(404, {});
  });
  const nativeURL = await listen(native),
    dir = await mkdtemp(path.join(tmpdir(), "media-"));
  const app = createGateway({
    upstream: nativeURL,
    storePath: path.join(dir, "groups.json"),
  });
  const base = await listen(app);
  t.after(async () => {
    await stop(app);
    await stop(native);
    await rm(dir, { recursive: true, force: true });
  });
  const media = `${base}/app/attachments/${F}/media?workspace_id=${W}`;
  assert.equal((await fetch(media)).status, 401);
  const login = await fetch(base + "/app/login/pat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Agent-Chat": "1" },
    body: JSON.stringify({ token: "mul_media_test" }),
  });
  const Cookie = login.headers.get("set-cookie").split(";")[0];
  const partial = await fetch(media, {
    headers: { Cookie, Range: "bytes=2-5" },
  });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("content-range"), "bytes 2-5/10");
  assert.equal(partial.headers.get("content-length"), "4");
  assert.equal(partial.headers.get("content-disposition"), "inline");
  assert.equal(partial.headers.get("cache-control"), "no-store");
  assert.equal(await partial.text(), "2345");
  assert.deepEqual(calls.at(-1), {
    auth: "Bearer mul_media_test",
    range: "bytes=2-5",
    workspace: W,
  });
  const head = await fetch(media, { method: "HEAD", headers: { Cookie } });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), "10");
  assert.equal(await head.text(), "");
  const badRange = await fetch(media, {
    headers: { Cookie, Range: "bytes=100-" },
  });
  assert.equal(badRange.status, 416);
  assert.equal(badRange.headers.get("content-range"), "bytes */10");
  streaming = true;
  const flowing = await fetch(media, {
    headers: { Cookie },
    signal: AbortSignal.timeout(3000),
  });
  const reader = flowing.body.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), "01234");
  releaseStream();
  let rest = "";
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    rest += new TextDecoder().decode(chunk.value);
  }
  assert.equal(rest, "56789");
  streaming = false;
  membership = false;
  assert.equal(
    (await fetch(media, { headers: { Cookie, Range: "bytes=2-5" } })).status,
    403,
  );
  membership = true;
  const before = calls.length;
  assert.equal(
    (
      await fetch(media.replace(W, "22222222-2222-4222-8222-222222222222"), {
        headers: { Cookie },
      })
    ).status,
    403,
  );
  assert.equal(calls.length, before);
  assert.equal(
    (await fetch(media + "&token=forbidden", { headers: { Cookie } })).status,
    400,
  );
  denied = true;
  assert.equal((await fetch(media, { headers: { Cookie } })).status, 404);
  denied = false;
  redirect = true;
  const moved = await fetch(media, { headers: { Cookie } });
  assert.equal(moved.status, 502);
  assert(!moved.headers.get("location"));
  assert(!(await moved.text()).includes("private-signed-file"));
  assert.equal(
    (
      await fetch(media, {
        method: "POST",
        headers: { Cookie, "X-Agent-Chat": "1" },
      })
    ).status,
    404,
  );
});
