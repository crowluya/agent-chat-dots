import { readOrcaConfig } from "./providers/orca/config.mjs";
import { createHash } from "node:crypto";
import path from "node:path";
import { homedir } from "node:os";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createGateway } from "./gateway.mjs";
import { QuotaService } from "./quota.mjs";
import { createQuotaProxy } from "./quota-proxy.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lock = JSON.parse(
  await readFile(path.join(root, "backend-lock.json"), "utf8"),
);
const dev = process.argv.includes("--dev");
const portsArg = process.argv.indexOf("--ports");
const portArg = process.argv.indexOf("--port");
const portSpec =
  portsArg >= 0
    ? process.argv[portsArg + 1]
    : portArg >= 0
      ? process.argv[portArg + 1]
      : process.env.APP_PORTS || process.env.PORT || "4481";
const ports = String(portSpec || "")
  .split(",")
  .map(Number);
if (
  !ports.length ||
  ports.some((p) => !Number.isInteger(p) || p < 1 || p > 65535) ||
  new Set(ports).size !== ports.length
)
  throw Error("Provide distinct valid ports with --ports or APP_PORTS");
const host = process.env.APP_HOST || "127.0.0.1";
const vite = dev
  ? await (
      await import("vite")
    ).createServer({
      root,
      server: { middlewareMode: true, hmr: false },
      appType: "spa",
    })
  : null;
const backend = process.env.APP_MANAGEMENT_BACKEND || "multica";
if (backend === "paperclip" && !process.env.PAPERCLIP_UPSTREAM_URL)
  throw Error("PAPERCLIP_UPSTREAM_URL is required for the selected backend");
const upstream =
  backend === "paperclip"
    ? process.env.PAPERCLIP_UPSTREAM_URL
    : process.env.MULTICA_UPSTREAM_URL || "http://localhost:8080";
const dataDir =
  process.env.APP_DATA_DIR ||
  (process.platform === "win32"
    ? path.join(
        process.env.LOCALAPPDATA || path.join(homedir(), "AppData", "Local"),
        "Agent Chat Sol",
        "data",
      )
    : path.join(root, ".local/app"));
const groupStorePath =
  process.env.APP_GROUP_STORE || path.join(dataDir, "groups.json");
const quotaProxy = createQuotaProxy();
const server = createGateway({
  backend,
  expectedVersion: lock.version,
  compatibleVersions: lock.compatibleVersions || [],
  upstream,
  quotaService: new QuotaService({ fetcher: quotaProxy?.fetcher }),
  distDir: path.join(root, "dist"),
  storePath: groupStorePath,
  sessionStorePath:
    process.env.APP_SESSION_STORE ||
    path.join(
      path.dirname(groupStorePath),
      `auth-sessions-${createHash("sha256")
        .update(JSON.stringify([backend, new URL(upstream).href]))
        .digest("hex")
        .slice(0, 16)}.enc`,
    ),
  onSessionEvent: (event) =>
    console.info(JSON.stringify({ event: "auth_session", ...event })),
  onVersionNotice: (notice) =>
    console.warn(
      JSON.stringify({ event: "backend_version_notice", ...notice }),
    ),
  conversationPath:
    process.env.APP_CONVERSATION_STORE ||
    path.join(dataDir, "group-conversations.sqlite"),
  secureCookies: process.env.APP_SECURE_COOKIES === "true",
  httpsOrigin: process.env.APP_HTTPS_ORIGIN,
  devMiddleware: vite?.middlewares,
  runtimeFileRegistry: process.env.APP_RUNTIME_FILES_CONFIG,
  orcaChat:
    backend === "multica" && process.env.APP_ORCA_CONFIG
      ? await readOrcaConfig(
          process.env.APP_ORCA_CONFIG,
          path.dirname(groupStorePath),
        )
      : undefined,
});
const listeners = ports.map((_, index) =>
  index ? server.createListener() : server,
);
let stopping;
const stop = () =>
  (stopping ||= (async () => {
    for (const listener of listeners) {
      listener.close();
      listener.closeAllConnections();
    }
    await server.gatewayClosed;
    await quotaProxy?.close();
    await vite?.close();
  })());
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
const results = await Promise.allSettled(
  listeners.map(
    (listener, index) =>
      new Promise((resolve, reject) => {
        const bindHost = index ? process.env.APP_SECONDARY_HOST || host : host;
        listener.once("error", reject);
        listener.listen(ports[index], bindHost, () => {
          listener.removeListener("error", reject);
          console.log(`agent-chat-sol: http://${bindHost}:${ports[index]}`);
          resolve();
        });
      }),
  ),
);
const failed = results.find((result) => result.status === "rejected");
if (failed) {
  await stop();
  throw failed.reason;
}
