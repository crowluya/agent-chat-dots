import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { copyData } from "./backup-data.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const listen = async (server) => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server.address().port;
};
const close = (server) => new Promise((resolve) => server.close(resolve));

test(
  "production gateway boots, serves the app and restores login from an offline data copy",
  { timeout: 30_000 },
  async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "acs smoke "));
    const assets = await readdir(path.join(root, "dist"));
    assert.ok(assets.includes("index.html"));
    for (const entry of [
      "agent-chat-sol.html",
      "prototype-review.html",
      "references",
    ])
      assert.ok(!assets.includes(entry), entry);
    const upstream = createServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/api/config")
        return res.end('{"server_version":"v0.7.0"}');
      if (
        req.url === "/api/me" &&
        req.headers.authorization === "Bearer mul_smoke"
      ) {
        return res.end('{"id":"demo-user","name":"Demo User"}');
      }
      res.writeHead(503).end("{}");
    });
    const upstreamPort = await listen(upstream);
    const reservation = createServer();
    const port = await listen(reservation);
    await close(reservation);
    const base = "http://127.0.0.1:" + port;
    const request = (route, init) =>
      fetch(base + route, {
        ...init,
        signal: AbortSignal.timeout(3000),
      });
    const config = path.join(dir, "gateway.env");
    let running;
    async function stop() {
      if (!running) return;
      const { child, exited } = running;
      running = undefined;
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGTERM");
      await exited;
    }
    async function start(store) {
      // Env files are used by each platform's foreground service runner.
      await writeFile(
        config,
        [
          "APP_HOST=127.0.0.1",
          "PORT=" + port,
        "APP_DATA_DIR='" + store + "'",
          "MULTICA_UPSTREAM_URL=http://127.0.0.1:" + upstreamPort,
        ].join("\n"),
      );
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !/^(APP_|MULTICA_|PAPERCLIP_|PORT$)/i.test(key),
        ),
      );
      const child = spawn(
        process.execPath,
        ["--env-file=" + config, "server/index.mjs"],
        {
          cwd: root,
          env,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let diagnostics = "";
      for (const stream of [child.stdout, child.stderr])
        stream.on("data", (chunk) => {
          diagnostics += chunk;
        });
      const exited = once(child, "exit");
      running = { child, exited };
      for (let i = 0; i < 60; i++) {
        if (child.exitCode !== null || child.signalCode !== null) break;
        const ready = await request("/readyz").catch(() => null);
        if (ready?.ok) return;
        await delay(100);
      }
      assert.fail("Gateway didn't become ready\n" + diagnostics);
    }
    try {
      const data = path.join(dir, "original data");
      const backup = path.join(dir, "offline backup");
      const restored = path.join(dir, "restored data");
      await start(data);
      assert.deepEqual(await (await request("/healthz")).json(), {
        status: "ok",
      });
      assert.equal((await request("/", { method: "HEAD" })).status, 200);
      assert.equal((await request("/prototype-review.html")).status, 404);
      const login = await request("/app/login/pat", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Agent-Chat": "1" },
        body: JSON.stringify({ token: "mul_smoke" }),
      });
      assert.equal(login.status, 200);
      const cookie = login.headers.get("set-cookie").split(";")[0];
      await stop();
      await copyData(data, backup);
      await assert.rejects(copyData(data, backup), { code: "EEXIST" });
      await copyData(backup, restored);
      await start(restored);
      const session = await request("/app/session", {
        headers: { Cookie: cookie },
      });
      assert.equal(session.status, 200);
      assert.equal((await session.json()).user.id, "demo-user");
      await close(upstream);
      assert.deepEqual(await (await request("/readyz")).json(), {
        status: "ok",
      });
    } finally {
      await stop();
      if (upstream.listening) await close(upstream);
      await rm(dir, { recursive: true, maxRetries: 4, force: true });
    }
  },
);
