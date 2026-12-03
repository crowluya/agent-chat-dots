import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createGateway } from "../server/gateway.mjs";
import { QuotaService } from "../server/quota.mjs";
const W = "11111111-1111-4111-8111-111111111111";
const listen = async (s) => {
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${s.address().port}`;
};
const stop = async (s) => {
  s.closeAllConnections();
  await new Promise((r) => s.close(r));
};

test("quota gateway requires real session + membership + host owner binding; refresh enforces CSRF and never leaks credentials", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "quota-gateway-"));
  let membership = true,
    calls = 0;
  const upstream = createServer((req, res) => {
    const data =
      req.url === "/api/me"
        ? {
            id:
              req.headers.authorization === "Bearer mul_owner"
                ? "owner"
                : "other",
          }
        : req.url === "/api/workspaces"
          ? membership
            ? [{ id: W }]
            : []
          : { server_version: "v0.4.29" };
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(data));
  });
  const quotaService = new QuotaService({
    credentials: async (p, user, workspace) =>
      p === "deepseek" && user === "owner" && workspace === W
        ? { token: "provider-private-secret" }
        : null,
    fetcher: async () => {
      calls++;
      return Response.json({
        is_available: true,
        balance_infos: [{ currency: "CNY", total_balance: "12.50" }],
      });
    },
  });
  const gateway = createGateway({
    upstream: await listen(upstream),
    storePath: path.join(dir, "groups.json"),
    quotaService,
  });
  const base = await listen(gateway);
  t.after(async () => {
    await stop(gateway);
    await stop(upstream);
    await rm(dir, { recursive: true, force: true });
  });
  const request = (p, init) => fetch(base + p, init);
  const login = async (token) => {
    const response = await request("/app/login/pat", {
      method: "POST",
      headers: { "X-Agent-Chat": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    assert.equal(response.status, 200);
    return response.headers.get("set-cookie").split(";")[0];
  };
  assert.equal((await request("/app/quota")).status, 401);
  const owner = await login("mul_owner"),
    other = await login("mul_other");
  const headers = { Cookie: owner, "X-Workspace-ID": W, "X-Agent-Chat": "1" };
  assert.equal(
    (await request("/app/quota", { headers: { Cookie: owner } })).status,
    400,
  );
  assert.equal(
    (
      await request("/app/quota", {
        headers: {
          ...headers,
          "X-Workspace-ID": "22222222-2222-4222-8222-222222222222",
        },
      })
    ).status,
    403,
  );
  const response = await request("/app/quota", { headers });
  assert.equal(response.headers.get("cache-control"), "no-store");
  const data = await response.json();
  assert.equal(data.providers[1].balances[0].amount, 12.5);
  assert(!JSON.stringify(data).includes("provider-private-secret"));
  assert.equal(calls, 1);
  const denied = await (
    await request("/app/quota", { headers: { ...headers, Cookie: other } })
  ).json();
  assert.equal(denied.providers[2].resetCards.state, "unconfigured");
  assert(
    denied.providers.every(
      (p) => p.state === "unconfigured" && !p.balances.length,
    ),
  );
  assert.equal(calls, 1);
  assert.equal(
    (
      await request("/app/quota/refresh", {
        method: "POST",
        headers: { Cookie: owner, "X-Workspace-ID": W },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request("/app/quota/refresh", {
        method: "POST",
        headers: { ...headers, Origin: "https://evil.example" },
      })
    ).status,
    403,
  );
  assert.equal(
    (await request("/app/quota/refresh", { method: "POST", headers })).status,
    200,
  );
  assert.equal(
    (await request("/app/quota", { method: "PUT", headers })).status,
    405,
  );
  membership = false;
  assert.equal((await request("/app/quota", { headers })).status, 403);
  assert.equal(calls, 1);
});
