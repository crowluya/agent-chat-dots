import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createGateway } from "../server/gateway.mjs";
import { multicaTransport } from "../server/providers/multica/transport.mjs";
import { readHourlyAvailability } from "../src/usage-hourly.ts";
import { listen, close, W } from "./helpers/management-fixture.mjs";

const runtime = "22222222-2222-4222-8222-222222222222";
const timezone = "Asia/Shanghai";
const date = "2026-11-17";

async function fixture(t) {
  const state = {
    status: 404,
    json: false,
    runtimeDenied: false,
    requests: [],
  };
  const native = createServer((req, res) => {
    const url = new URL(req.url, "http://fixture");
    const json = (status, data) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (url.pathname === "/api/me") return json(200, { id: "test-member" });
    if (url.pathname === "/api/workspaces") return json(200, [{ id: W }]);
    if (url.pathname === "/api/config")
      return json(200, { server_version: "v0.8.2" });
    state.requests.push({
      path: url.pathname,
      query: url.search,
      workspace: req.headers["x-workspace-id"],
      auth: req.headers.authorization,
    });
    if (state.runtimeDenied && url.searchParams.has("runtime_id"))
      return json(404, { error: "runtime not found" });
    if (state.json)
      return json(state.status, {
        date: url.searchParams.get("date"),
        timezone: url.searchParams.get("tz"),
        hours: [],
      });
    res.writeHead(state.status, {
      "content-type": "text/plain; charset=utf-8",
    });
    res.end(
      state.status === 404
        ? "404 page not found\n"
        : "<html>must-not-leak-native-debug</html>",
    );
  });
  const upstream = await listen(native);
  const gateway = createGateway({ upstream });
  const base = await listen(gateway);
  t.after(async () => {
    await close(gateway);
    await close(native);
  });
  const login = await fetch(base + "/app/login/pat", {
    method: "POST",
    headers: { "X-Agent-Chat": "1", "Content-Type": "application/json" },
    body: JSON.stringify({ token: "mul_fixture" }),
  });
  assert.equal(login.status, 200);
  const Cookie = login.headers.get("set-cookie").split(";")[0];
  const read = async (endpoint) => {
    const response = await fetch(base + endpoint, {
      headers: { Cookie, "X-Workspace-ID": W },
    });
    const data = await response.json();
    if (!response.ok)
      throw Object.assign(Error(data.error), { status: response.status });
    return data;
  };
  return { state, read, upstream, base };
}

test("real plaintext 404 passes through gateway and activates today/yesterday capability handling", async (t) => {
  const { state, read } = await fixture(t);
  for (const day of [date, "2026-11-16"]) {
    for (const rt of [undefined, runtime]) {
      assert.deepEqual(await readHourlyAvailability(read, day, timezone, rt), {
        supported: false,
      });
    }
  }
  assert.ok(
    state.requests.every(
      (r) => r.workspace === W && r.auth === "Bearer mul_fixture",
    ),
  );
  assert.ok(state.requests.every((r) => !r.path.includes("by-hour")));
});

test("gateway preserves text HTTP errors without leaking HTML or turning errors into successful empty hours", async (t) => {
  const { state, read } = await fixture(t);
  for (const status of [404, 405, 501]) {
    state.status = status;
    assert.deepEqual(await readHourlyAvailability(read, date, timezone), {
      supported: false,
    });
  }
  for (const status of [403, 429, 500, 502, 503]) {
    state.status = status;
    await assert.rejects(
      readHourlyAvailability(read, date, timezone),
      (e) => e.status === status && !e.message.includes("must-not-leak"),
    );
  }
  state.status = 200;
  await assert.rejects(
    readHourlyAvailability(read, date, timezone),
    (e) => e.status === 502 && /响应格式异常/.test(e.message),
  );
});

test("valid selected-day responses still work; private-runtime 404 never falls back to a workspace report", async (t) => {
  const { state, read } = await fixture(t);
  state.status = 200;
  state.json = true;
  for (const day of [date, "2026-11-16"]) {
    const availability = await readHourlyAvailability(read, day, timezone);
    assert.equal(availability.supported, true);
    assert.equal(availability.report.date, day);
  }
  state.runtimeDenied = true;
  await assert.rejects(
    readHourlyAvailability(read, date, timezone, runtime),
    (e) => e.status === 404,
  );
});

test("provider read also preserves missing-route, permission and server HTTP status on non-JSON errors", async (t) => {
  const { state, upstream } = await fixture(t);
  const transport = multicaTransport({ target: new URL(upstream) });
  for (const status of [404, 405, 403, 429, 500, 501, 503]) {
    state.status = status;
    await assert.rejects(
      transport.read(
        { token: "mul_fixture" },
        "/api/dashboard/usage/hourly",
        undefined,
        W,
      ),
      (e) => e.status === status && !e.message.includes("must-not-leak"),
    );
  }
  state.status = 200;
  await assert.rejects(
    transport.read(
      { token: "mul_fixture" },
      "/api/dashboard/usage/hourly",
      undefined,
      W,
    ),
    (e) => e.status === 502,
  );
});
