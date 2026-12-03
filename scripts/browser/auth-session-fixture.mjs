// Real application gateway and encrypted session file; synthetic native auth only.
import { createServer } from "node:http";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { createGateway } from "../../server/gateway.mjs";
import {
  nativeFixture,
  listen,
  close,
} from "../../tests/helpers/management-fixture.mjs";
const dir = await mkdtemp(path.join(tmpdir(), "auth-browser-"));
const fixture = nativeFixture(),
  fallback = await listen(fixture.server);
const state = {
  revoked: false,
  meUnavailable: false,
  resourceDenied: false,
  logins: 0,
  renewals: 0,
  restarts: 0,
};
const tokens = new Set();
const json = (res, status, value, headers = {}) => {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(JSON.stringify(value));
};
const native = createServer(async (req, res) => {
  if (req.url === "/api/config")
    return json(res, 200, {
      server_version: process.argv.includes("--unverified-version")
        ? "v0.8.2"
        : "v0.4.29",
    });
  if (req.url === "/auth/send-code") return json(res, 200, { sent: true });
  if (req.url === "/auth/verify-code") {
    for await (const _ of req) {
    }
    state.logins++;
    const token = `synthetic-email-${state.logins}`;
    tokens.add(token);
    state.revoked = false;
    return json(res, 200, { token });
  }
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  if (state.revoked || !tokens.has(token))
    return json(res, 401, { error: "expired" });
  if (req.url === "/api/me")
    return json(res, state.meUnavailable ? 503 : 200, {
      id: "same:user",
      name: "Session QA",
      email: "fixture@example.invalid",
    });
  if (req.url === "/api/auth/refresh") {
    state.renewals++;
    const next = `synthetic-renewed-${state.renewals}`;
    tokens.add(next);
    return json(res, 200, {
      renewed: true,
      token: next,
      check_again_in_seconds: 6,
    });
  }
  if (req.url.startsWith("/api/chat/sessions"))
    return json(
      res,
      state.resourceDenied ? 401 : 200,
      state.resourceDenied ? { error: "resource denied" } : [],
    );
  if (req.url === "/api/runtimes") return json(res, 200, []);
  const response = await fetch(fallback + req.url, {
    headers: { authorization: req.headers.authorization || "" },
    method: req.method,
    ...(!["GET", "HEAD"].includes(req.method)
      ? { body: Readable.toWeb(req), duplex: "half" }
      : {}),
  });
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (response.body) Readable.fromWeb(response.body).pipe(res);
  else res.end();
});
const upstream = await listen(native);
const options = {
  upstream,
  storePath: path.join(dir, "groups.json"),
  sessionStorePath: path.join(dir, "sessions.enc"),
  distDir: path.resolve("dist"),
};
let app;
async function start() {
  app = createGateway(options);
  await new Promise((r) => app.listen(4486, "127.0.0.1", r));
}
await start();
const control = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname !== "/__qa/auth") return json(res, 404, {});
  if (url.searchParams.has("resourceDenied"))
    state.resourceDenied = url.searchParams.get("resourceDenied") === "true";
  if (url.searchParams.has("meUnavailable"))
    state.meUnavailable = url.searchParams.get("meUnavailable") === "true";
  if (url.searchParams.has("revoked"))
    state.revoked = url.searchParams.get("revoked") === "true";
  if (url.searchParams.has("restart")) {
    await close(app);
    await app.gatewayClosed;
    state.restarts++;
    await start();
  }
  let encrypted = true;
  try {
    const raw = await readFile(options.sessionStorePath, "utf8");
    for (const token of tokens) if (raw.includes(token)) encrypted = false;
  } catch {}
  json(
    res,
    200,
    { ...state, encrypted },
    { "access-control-allow-origin": "http://127.0.0.1:4486" },
  );
});
await new Promise((r) => control.listen(4487, "127.0.0.1", r));
console.log(
  JSON.stringify({
    pid: process.pid,
    application: "http://127.0.0.1:4486",
    control: "http://127.0.0.1:4487/__qa/auth",
    synthetic: true,
  }),
);
let stopping;
process.on("SIGTERM", () => {
  stopping ||= (async () => {
    await close(app);
    await app.gatewayClosed;
    await close(control);
    await close(native);
    await close(fixture.server);
    await rm(dir, { recursive: true, force: true });
  })();
});
