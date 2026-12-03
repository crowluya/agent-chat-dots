// Optional independent, read-only connector. Never runs caller-selected code.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { timingSafeEqual } from "node:crypto";
import { RuntimeFileEngine, fileError } from "./runtime-file-engine.mjs";
import { verifyFileRequest } from "./runtime-files.mjs";

export function createRuntimeFileAgent({ id, token, roots }) {
  if (
    !id ||
    typeof token !== "string" ||
    token.length < 32 ||
    !Array.isArray(roots)
  )
    throw Error(
      "Configure machine id, a dedicated 32+ character token, and explicit roots",
    );
  const engine = new RuntimeFileEngine(roots);
  let inflight = 0;
  return createServer(async (req, res) => {
    let counted = false;
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    try {
      const actual = Buffer.from(req.headers.authorization || ""),
        expected = Buffer.from(`Bearer ${token}`);
      if (
        actual.length !== expected.length ||
        !timingSafeEqual(actual, expected)
      )
        throw fileError(401, "电脑连接认证失败");
      if (req.method !== "POST" || req.url !== "/query")
        throw fileError(404, "文件接口不存在");
      if (inflight >= 8) throw fileError(429, "电脑文件服务繁忙");
      inflight++;
      counted = true;
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 8192) throw fileError(413, "请求过大");
        chunks.push(chunk);
      }
      const { permit, ...data } = JSON.parse(
        Buffer.concat(chunks).toString("utf8"),
      );
      if (!verifyFileRequest(token, id, data, permit))
        throw fileError(403, "文件请求授权无效或已过期");
      const result =
        data.action === "capabilities"
          ? {
              protocol: "files-v2",
              machine_id: id,
              root_identity: true,
              computer_browsing: true,
              runtime_viewer: true,
            }
          : await engine.query(
              data,
              AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
            );
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...(permit.subject.runtime && !permit.subject.agent
          ? { "X-Files-Viewer-Scope": "runtime-v1" }
          : {}),
        ...(data.root_identity
          ? { "X-Files-Root-Identity": data.root_identity }
          : {}),
        ...(data.access_scope === "computer"
          ? { "X-Files-Computer-Read-Policy": "v1" }
          : {}),
      });
      res.end(JSON.stringify(result));
    } catch (error) {
      if (!res.destroyed) {
        res.writeHead(error.status || 400, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        });
        res.end(
          JSON.stringify({
            error: error.status ? error.message : "电脑文件读取失败",
          }),
        );
      }
    } finally {
      if (counted) inflight--;
    }
  });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const ci = process.argv.indexOf("--config"),
    pi = process.argv.indexOf("--port");
  if (ci < 0 || !process.argv[ci + 1])
    throw Error(
      "Usage: node server/runtime-file-agent.mjs --config <private-json> [--port 4490]",
    );
  const config = JSON.parse(await readFile(process.argv[ci + 1], "utf8"));
  const port = pi >= 0 ? Number(process.argv[pi + 1]) : 4490;
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("Invalid port");
  const server = createRuntimeFileAgent(config);
  server.listen(port, "127.0.0.1", () =>
    console.log(`runtime files: http://127.0.0.1:${port}`),
  );
  const stop = () => {
    server.close();
    server.closeAllConnections();
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
