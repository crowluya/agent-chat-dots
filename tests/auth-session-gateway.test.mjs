import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createGateway } from "../server/gateway.mjs";
import { multicaTransport } from "../server/providers/multica/transport.mjs";
const W = "11111111-1111-4111-8111-111111111111";
const T = "22222222-2222-4222-8222-222222222222";
const listen = async (s) => {
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${s.address().port}`;
};
const close = async (s) => {
  s.closeAllConnections();
  await new Promise((r) => s.close(r));
  if (s.gatewayClosed) await s.gatewayClosed;
};
const json = (res, status, value) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
};
async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "auth-gateway-"));
  const state = {
    meStatus: 200,
    resourceStatus: 200,
    writes: 0,
    renewals: 0,
    renewStatus: 200,
    foreign: false,
    hold: null,
  };
  const native = createServer(async (req, res) => {
    if (req.url === "/api/config")
      return json(res, 200, { server_version: "v0.4.29" });
    if (req.url === "/auth/verify-code")
      return json(res, 200, { token: "fixture-email-session" });
    if (req.url === "/api/me")
      return json(res, state.meStatus, {
        id:
          state.foreign && req.headers.authorization?.includes("renewed")
            ? "foreign"
            : "member",
        name: "Member",
      });
    if (req.url === "/api/workspaces")
      return json(res, 200, [{ id: W, slug: "qa", name: "QA" }]);
    if (req.url === "/api/auth/refresh") {
      state.renewals++;
      if (state.hold) await state.hold;
      return json(res, state.renewStatus, {
        renewed: true,
        token: `fixture-renewed-${state.renewals}`,
        check_again_in_seconds: 6,
      });
    }
    if (req.method === "POST") state.writes++;
    return json(
      res,
      state.resourceStatus,
      state.resourceStatus === 200 ? [] : { error: "resource unavailable" },
    );
  });
  const upstream = await listen(native),
    storePath = path.join(dir, "groups.json"),
    sessionStorePath = path.join(dir, "sessions.enc");
  const gateways = [];
  const start = async () => {
    const server = createGateway({ upstream, storePath, sessionStorePath });
    const base = await listen(server);
    gateways.push(server);
    return { server, base };
  };
  t.after(async () => {
    for (const s of gateways) if (s.listening) await close(s);
    await close(native);
    await rm(dir, { recursive: true, force: true });
  });
  return { state, upstream, start, sessionStorePath };
}
const signin = async (base, method = "pat") => {
  const response = await fetch(base + `/app/login/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json", "X-Agent-Chat": "1" },
    body: JSON.stringify(
      method === "pat"
        ? { token: "mul_fixture_private" }
        : { email: "fixture@example.invalid", code: "123456" },
    ),
  });
  assert.equal(response.status, 200);
  return {
    cookie: response.headers.get("set-cookie").split(";")[0],
    data: await response.json(),
  };
};
test("an actual gateway restart preserves the login and generation; explicit logout remains logged out after another restart", async (t) => {
  const f = await fixture(t);
  let app = await f.start();
  const auth = await signin(app.base, "verify-code");
  assert.ok(!JSON.stringify(auth.data).includes("fixture-email-session"));
  const encrypted = await readFile(f.sessionStorePath, "utf8");
  assert.ok(!encrypted.includes("fixture-email-session"));
  assert.ok(!encrypted.includes(auth.cookie.split("=")[1]));
  await close(app.server);
  app = await f.start();
  const response = await fetch(app.base + "/app/session", {
    headers: { Cookie: auth.cookie },
  });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).identity, auth.data.identity);
  assert.equal(
    (
      await fetch(app.base + "/app/session", {
        method: "DELETE",
        headers: { Cookie: auth.cookie, "X-Agent-Chat": "1" },
      })
    ).status,
    200,
  );
  await close(app.server);
  app = await f.start();
  assert.equal(
    (
      await fetch(app.base + "/app/session", {
        headers: { Cookie: auth.cookie },
      })
    ).status,
    401,
  );
});
test("resource-only 401s and inconclusive identity checks preserve login; real identity failure deletes it without replaying writes", async (t) => {
  const f = await fixture(t),
    app = await f.start(),
    auth = await signin(app.base);
  const headers = {
    Cookie: auth.cookie,
    "X-Workspace-ID": W,
    "X-Agent-Chat": "1",
    "X-Management-Session": auth.data.identity.generation,
  };
  f.state.resourceStatus = 401;
  assert.equal(
    (await fetch(app.base + `/api/tasks/${T}/messages`, { headers })).status,
    403,
  );
  assert.equal(
    (await fetch(app.base + "/app/management/agents", { headers })).status,
    403,
  );
  assert.equal(
    (await fetch(app.base + "/app/session", { headers })).status,
    200,
  );
  assert.equal(
    (
      await fetch(app.base + "/api/chat/sessions", {
        method: "POST",
        headers,
        body: "{}",
      })
    ).status,
    403,
  );
  assert.equal(f.state.writes, 1);
  f.state.meStatus = 503;
  assert.equal(
    (await fetch(app.base + `/api/tasks/${T}/messages`, { headers })).status,
    503,
  );
  f.state.meStatus = 200;
  assert.equal(
    (await fetch(app.base + "/app/session", { headers })).status,
    200,
  );
  f.state.meStatus = 401;
  assert.equal(
    (await fetch(app.base + `/api/tasks/${T}/messages`, { headers })).status,
    401,
  );
  await close(app.server);
  const next = await f.start();
  assert.equal(
    (await fetch(next.base + "/app/session", { headers })).status,
    401,
  );
  assert.equal(f.state.writes, 1);
});
test("active email credentials renew in place at server cadence, coalesce and survive transient renewal failure", async (t) => {
  const f = await fixture(t);
  let now = 0,
    current = {
      id: "local",
      generation: "stable",
      authKind: "session",
      token: "fixture-email-session",
      user: { id: "member" },
    };
  const transport = multicaTransport({
    target: new URL(f.upstream),
    expectedVersion: null,
    now: () => now,
    resolveSession: () => {
      if (!current) throw Object.assign(Error("logged out"), { status: 401 });
      return current;
    },
    commitRenewal: (input, previous, token) => {
      if (current !== input || current.token !== previous) return false;
      current = { ...current, token };
      return true;
    },
  });
  await Promise.all([
    transport.read(current, "/api/agents"),
    transport.read(current, "/api/projects"),
    transport.read(current, "/api/agents"),
  ]);
  assert.equal(f.state.renewals, 1);
  assert.equal(current.token, "fixture-renewed-1");
  assert.equal(current.generation, "stable");
  now = 180000;
  await transport.read(current, "/api/agents");
  assert.equal(f.state.renewals, 2);
  assert.equal(current.token, "fixture-renewed-2");
  f.state.renewStatus = 503;
  now += 180000;
  await transport.read(current, "/api/agents");
  assert.equal(current.token, "fixture-renewed-2");
  const calls = f.state.renewals;
  await transport.read(current, "/api/agents");
  assert.equal(f.state.renewals, calls);
  f.state.renewStatus = 200;
  now += 1000;
  await transport.read(current, "/api/agents");
  assert.equal(current.token, `fixture-renewed-${calls + 1}`);
  f.state.foreign = true;
  now += 180000;
  const token = current.token;
  await transport.read(current, "/api/agents");
  assert.equal(
    current.token,
    token,
    "a different principal must never replace this login",
  );
});
test("logout during an in-flight renewal cannot persist credentials or submit the waiting operation", async (t) => {
  const f = await fixture(t);
  let release;
  f.state.hold = new Promise((r) => (release = r));
  let current = {
      id: "local",
      generation: "stable",
      authKind: "session",
      token: "fixture-email-session",
      user: { id: "member" },
    },
    commits = 0;
  const transport = multicaTransport({
    target: new URL(f.upstream),
    expectedVersion: null,
    resolveSession: () => {
      if (!current) throw Object.assign(Error("logged out"), { status: 401 });
      return current;
    },
    commitRenewal: () => {
      if (!current) return false;
      commits++;
      return true;
    },
  });
  const pending = transport.read(current, "/api/chat/sessions", {
    method: "POST",
    body: "{}",
  });
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 2000;
    const check = () => {
      if (f.state.renewals) resolve();
      else if (Date.now() > deadline) reject(Error("renewal did not start"));
      else setImmediate(check);
    };
    check();
  });
  current = null;
  release();
  await assert.rejects(pending, (e) => e.status === 401);
  assert.equal(commits, 0);
  assert.equal(f.state.writes, 0);
});

test("a session-file write failure does not crash a 401 handler or resurrect a deleted login", async (t) => {
  const fs = (await import("node:fs")).default;
  const f = await fixture(t),
    app = await f.start(),
    auth = await signin(app.base);
  const headers = { Cookie: auth.cookie, "X-Workspace-ID": W };
  const original = fs.renameSync;
  const mock = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === f.sessionStorePath)
      throw Object.assign(Error("write failed"), { code: "EIO" });
    return original(from, to);
  });
  f.state.resourceStatus = 401;
  f.state.meStatus = 401;
  assert.equal(
    (await fetch(app.base + `/api/tasks/${T}/messages`, { headers })).status,
    503,
  );
  mock.mock.restore();
  assert.equal(
    (await fetch(app.base + `/api/tasks/${T}/messages`, { headers })).status,
    401,
  );
  await close(app.server);
  const next = await f.start();
  assert.equal(
    (await fetch(next.base + "/app/session", { headers })).status,
    401,
  );
});
