import { paperclipFixture } from "../../tests/helpers/paperclip-fixture.mjs";
// Local disposable fixture only. No real credentials or production storage.
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer as createVite } from "vite";
import { createGateway } from "../../server/gateway.mjs";
import {
  nativeFixture,
  MinimalManagementProvider,
  listen,
  close,
} from "../../tests/helpers/management-fixture.mjs";

const dir = await mkdtemp(path.join(tmpdir(), "management-ui-"));
const paperclip = process.argv.includes("--paperclip");
const native = paperclip ? paperclipFixture() : nativeFixture();
native.state.fault =
  process.argv.find((arg) => arg.startsWith("--fault="))?.slice(8) || "";
if (paperclip && process.argv.includes("--unverified"))
  native.state.commit = null;
if (paperclip && process.argv.includes("--assign-agent")) {
  native.state.issues[0].assigneeAgentId = native.state.agents[0].id;
  native.state.issues[0].assigneeUserId = null;
  native.state.issues[0].status = "todo";
}
const upstream = await listen(native.server);
const vite = await createVite({
  server: { middlewareMode: true, hmr: false },
  appType: "spa",
});
const provider =
  paperclip || process.argv.includes("--multica")
    ? undefined
    : new MinimalManagementProvider();
const server = createGateway({
  upstream,
  backend: paperclip ? "paperclip" : "multica",
  storePath: path.join(dir, "groups.json"),
  managementProvider: provider,
  connectionId: "browser-fixture",
  devMiddleware: vite.middlewares,
});
console.log(
  JSON.stringify({
    url: await listen(server),
    backend: paperclip ? "paperclip" : provider ? "minimal" : "multica",
  }),
);
let stopping;
const stop = () =>
  (stopping ||= (async () => {
    await close(server);
    await server.gatewayClosed;
    await close(native.server);
    await vite.close();
    console.log(
      JSON.stringify({
        nativeRuntimeRequests: native.state.calls.filter(
          (c) => c.path === "/api/runtimes",
        ).length,
        nativeWrites: native.state.writes.length,
        executions: native.state.executions,
        hires: native.state.hires || 0,
        comments: provider?.comments.length,
      }),
    );
    await rm(dir, { recursive: true, force: true });
  })());
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
