import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createGateway } from "../server/gateway.mjs";

const lock = JSON.parse(
  await readFile(new URL("../backend-lock.json", import.meta.url)),
);
const W = "11111111-1111-4111-8111-111111111111";
const S = "22222222-2222-4222-8222-222222222222";
const listen = async (server) => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
};
const stop = async (server) => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
};
for (const [version, configStatus, wanted] of [
  ["v0.4.29", 200, 202],
  ["v0.7.0", 200, 202],
  ["v0.8.2", 200, 202],
  ["v99.0.0", 200, 202],
  [undefined, 200, 202],
  ["v0.7.0", 503, 202],
]) {
  test(`advisory version check allows ${version ?? "missing version"} (config ${configStatus}) without duplicate writes`, async (t) => {
    let writes = 0;
    const upstream = createServer(async (req, res) => {
      const json = (status, data) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(data));
      };
      if (req.url === "/api/config")
        return json(configStatus, { server_version: version });
      if (req.url === "/api/me") return json(200, { id: "user" });
      if (req.url === `/api/chat/sessions/${S}/messages`) {
        writes++;
        let data = "";
        for await (const chunk of req) data += chunk;
        assert.equal(JSON.parse(data).content, "one request");
        assert.equal(req.headers["x-workspace-id"], W);
        assert.equal(req.headers.authorization, "Bearer mul_test");
        return json(202, { task_id: "accepted-once" });
      }
      json(404, {});
    });
    const gateway = createGateway({
      upstream: await listen(upstream),
      expectedVersion: lock.version,
      compatibleVersions: lock.compatibleVersions,
    });
    const base = await listen(gateway);
    t.after(async () => {
      await stop(gateway);
      await stop(upstream);
    });
    const login = await fetch(base + "/app/login/pat", {
      method: "POST",
      headers: { "X-Agent-Chat": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ token: "mul_test" }),
    });
    assert.equal(login.status, 200);
    const response = await fetch(base + `/api/chat/sessions/${S}/messages`, {
      method: "POST",
      headers: {
        Cookie: login.headers.get("set-cookie").split(";")[0],
        "X-Workspace-ID": W,
        "X-Agent-Chat": "1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ content: "one request" }),
    });
    assert.equal(response.status, wanted);
    assert.equal(writes, wanted === 202 ? 1 : 0);
    const data = await response.json();
    if (wanted === 202) assert.equal(data.task_id, "accepted-once");
    if (wanted === 409) {
      assert(data.error.includes(version || "未提供版本"));
      assert(data.error.includes("v0.7.0"));
    }
  });
}

// The diagnostic endpoint must not become a hidden write dependency.
test("a stalled version probe cannot delay a native write and diagnostic failures never retry it", async (t) => {
  const { multicaTransport } =
    await import("../server/providers/multica/transport.mjs");
  let release,
    writes = 0,
    configs = 0;
  const upstream = createServer(async (req, res) => {
    const send = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.url === "/api/config") {
      configs++;
      release = () => send(200, { server_version: "v0.8.2" });
      return;
    }
    writes++;
    for await (const _ of req) {
    }
    send(200, { accepted: true });
  });
  const target = new URL(await listen(upstream));
  t.after(() => stop(upstream));
  const notices = [];
  const transport = multicaTransport({
    target,
    expectedVersion: lock.version,
    compatibleVersions: lock.compatibleVersions,
    onVersionNotice: (notice) => notices.push(notice),
  });
  const result = await transport.read(
    { token: "mul_fixture" },
    "/api/chat/sessions/room/messages",
    { method: "POST", body: JSON.stringify({ content: "one" }) },
    W,
  );
  assert.equal(result.accepted, true);
  assert.equal(writes, 1);
  assert.equal(configs, 1);
  assert.equal(notices.length, 0);
  release();
  const status = await transport.inspectVersion();
  assert.equal(status.mode, "advisory");
  assert.equal(status.status, "unverified");
  assert.equal(status.backendVersion, "v0.8.2");
  assert.equal(notices.length, 1);
  await transport.read(
    { token: "mul_fixture" },
    "/api/chat/sessions/room/messages",
    { method: "POST", body: "{}" },
    W,
  );
  assert.equal(writes, 2);
  assert.equal(configs, 1);
  assert.equal(notices.length, 1);
});

test("advisory version notices are coalesced and config/malformed failures never become operation failures", async (t) => {
  const { multicaTransport } =
    await import("../server/providers/multica/transport.mjs");
  let clock = 1,
    version = "v0.8.2",
    invalid = false,
    calls = 0;
  const upstream = createServer((req, res) => {
    calls++;
    res.writeHead(invalid ? 503 : 200, { "content-type": "application/json" });
    res.end(invalid ? "not json" : JSON.stringify({ server_version: version }));
  });
  const target = new URL(await listen(upstream));
  t.after(() => stop(upstream));
  const notices = [];
  const transport = multicaTransport({
    target,
    expectedVersion: lock.version,
    compatibleVersions: lock.compatibleVersions,
    now: () => clock,
    onVersionNotice: (notice) => notices.push(notice),
  });
  await Promise.all([transport.inspectVersion(), transport.inspectVersion()]);
  assert.equal(calls, 1);
  assert.equal(notices.length, 1);
  clock += 61_000;
  await transport.inspectVersion();
  assert.equal(calls, 2);
  assert.equal(notices.length, 1);
  invalid = true;
  clock += 61_000;
  assert.equal((await transport.inspectVersion()).status, "unavailable");
  assert.equal(notices.length, 2);
  invalid = false;
  version = "v0.7.0";
  clock += 61_000;
  assert.equal((await transport.inspectVersion()).status, "reviewed");
  version = "v0.8.3";
  clock += 61_000;
  assert.equal((await transport.inspectVersion()).status, "unverified");
  assert.equal(notices.length, 3);
});

test("a real native rejection remains visible and no write is automatically retried", async (t) => {
  const { multicaTransport } =
    await import("../server/providers/multica/transport.mjs");
  let writes = 0;
  const upstream = createServer(async (req, res) => {
    if (req.url === "/api/config") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ server_version: "v0.8.2" }));
      return;
    }
    writes++;
    for await (const _ of req) {
    }
    res.writeHead(409, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "native conflict" }));
  });
  const transport = multicaTransport({
    target: new URL(await listen(upstream)),
    expectedVersion: lock.version,
  });
  t.after(() => stop(upstream));
  await assert.rejects(
    transport.read(
      { token: "mul_fixture" },
      "/api/issues/item/comments",
      { method: "POST", body: "{}" },
      W,
    ),
    (e) => e.status === 409 && e.message === "native conflict",
  );
  assert.equal(writes, 1);
});
