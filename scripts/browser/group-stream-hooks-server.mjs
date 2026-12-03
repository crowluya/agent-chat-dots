import { createServer } from "node:http";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
const directory = await mkdtemp(path.join(tmpdir(), "stream-hooks-"));
await build({
  entryPoints: ["scripts/browser/group-stream-hooks.tsx"],
  outfile: path.join(directory, "app.js"),
  bundle: true,
  format: "esm",
  jsx: "automatic",
  platform: "browser",
});
const streams = new Set(),
  reads = [];
const json = (res, value) => {
  res.writeHead(200, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(value));
};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/state") return json(res, { reads });
  if (url.pathname === "/events") {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
    });
    res.write(": connected\n\n");
    streams.add(res);
    req.on("close", () => streams.delete(res));
    return;
  }
  if (url.pathname === "/burst") {
    const context = {
      connectionId: "stream-qa",
      principalId: "qa-user",
      scopeId: "qa-workspace",
      generation: url.searchParams.get("generation") || "old",
    };
    for (const stream of streams)
      stream.write(
        [1, 2, 3]
          .map(
            (seq) =>
              "data: " +
              JSON.stringify({
                context,
                event: { type: "task:message", payload: { seq } },
              }) +
              "\n\n",
          )
          .join(""),
      );
    return json(res, {});
  }
  if (url.pathname === "/rows") {
    const row = {
      generation: url.searchParams.get("generation"),
      started: Date.now(),
      complete: false,
      aborted: false,
    };
    reads.push(row);
    const timer = setTimeout(() => {
      row.complete = true;
      json(res, [
        {
          seq: 0,
          type: "text",
          content: row.generation + " incremental fragment",
        },
      ]);
    }, 800);
    res.on("close", () => {
      clearTimeout(timer);
      row.aborted = !res.writableFinished;
    });
    return;
  }
  if (url.pathname === "/app.js") {
    res.writeHead(200, { "content-type": "text/javascript" });
    return res.end(await readFile(path.join(directory, "app.js")));
  }
  res.writeHead(200, { "content-type": "text/html" });
  res.end(
    '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/app.js"></script>',
  );
});
await new Promise((r) => server.listen(4491, "127.0.0.1", r));
console.log(
  JSON.stringify({
    pid: process.pid,
    url: "http://127.0.0.1:4491",
    synthetic: true,
  }),
);
process.on("SIGTERM", async () => {
  for (const stream of streams) stream.end();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await rm(directory, { recursive: true, force: true });
});
