// Temporary loopback-only UI verification with synthetic Multica identity.
// Provider data is real and read-only when QUOTA_LIVE_TEST=1 is explicit.
// Never points at an existing Multica instance or shared application database.
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomBytes } from "node:crypto";
import { createGateway } from "../../server/gateway.mjs";
import { QuotaService } from "../../server/quota.mjs";
import { localQuotaCredentials } from "../../server/quota-credentials.mjs";
if (process.env.QUOTA_LIVE_TEST !== "1")
  throw new Error("Explicit QUOTA_LIVE_TEST=1 is required.");
const dir = await mkdtemp(path.join(process.cwd(), ".local/quota-browser-"));
const W = "11111111-1111-4111-8111-111111111111",
  user = "quota-ui-verification";
const token = "mul_quota_fixture_" + randomBytes(16).toString("hex");
const upstream = createServer((req, res) => {
  if (
    req.url !== "/api/config" &&
    req.headers.authorization !== `Bearer ${token}`
  ) {
    res.writeHead(401);
    res.end("{}");
    return;
  }
  const data =
    req.url === "/api/me"
      ? { id: user, name: "额度界面验证", email: "fixture@example.invalid" }
      : req.url === "/api/config"
        ? { server_version: "v0.4.29" }
        : req.url === "/api/workspaces"
          ? [{ id: W, slug: "quota-ui", name: "隔离验证 · 真实服务商额度" }]
          : req.url.startsWith("/api/projects")
            ? { projects: [] }
            : [];
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(data));
});
await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
const service = new QuotaService({
  credentials: localQuotaCredentials({
    env: {
      ...process.env,
      APP_QUOTA_USER_ID: user,
      APP_QUOTA_WORKSPACE_IDS: W,
      APP_QUOTA_CODEX_AUTH_FILE:
        process.env.APP_QUOTA_CODEX_AUTH_FILE ||
        path.join(os.homedir(), ".codex/auth.json"),
    },
  }),
});
const gateway = createGateway({
  upstream: `http://127.0.0.1:${upstream.address().port}`,
  distDir: path.resolve("dist"),
  storePath: path.join(dir, "groups.json"),
  conversationPath: ":memory:",
  quotaService: service,
});
await new Promise((r) =>
  gateway.listen(Number(process.env.QUOTA_TEST_PORT || 4497), "127.0.0.1", r),
);
console.log(
  JSON.stringify({
    url: `http://127.0.0.1:${gateway.address().port}/#/statistics/quota`,
    fixtureLoginToken: token,
  }),
);
const stop = async () => {
  gateway.closeAllConnections();
  upstream.closeAllConnections();
  await Promise.all([
    new Promise((r) => gateway.close(r)),
    new Promise((r) => upstream.close(r)),
  ]);
  await rm(dir, { recursive: true, force: true });
};
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
