import { randomUUID } from "node:crypto";
import { open, realpath, stat } from "node:fs/promises";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import path from "node:path";

const MAX_REPLY_BYTES = 8 * 1024 * 1024;

export class OrcaError extends Error {
  constructor(message, status, code, outcome = "not_submitted") {
    super(message);
    this.status = status;
    this.code = code;
    this.outcome = outcome;
  }
}

function disconnected(outcome) {
  return new OrcaError(
    "无法连接本机 Orca，请检查运行时状态。",
    503,
    "orca_unavailable",
    outcome,
  );
}

async function runtimeEndpoint(metadataFile) {
  const uid = process.getuid?.();
  const file = await open(metadataFile);
  let metadata;
  try {
    const info = await file.stat();
    if (
      !info.isFile() ||
      info.uid !== uid ||
      info.mode & 0o077 ||
      info.size > 16384
    )
      throw disconnected();
    metadata = JSON.parse(await file.readFile("utf8"));
  } finally {
    await file.close();
  }
  const endpoint = metadata.transports?.find(
    (item) => item.kind === "unix",
  )?.endpoint;
  if (
    typeof endpoint !== "string" ||
    !path.isAbsolute(endpoint) ||
    typeof metadata.authToken !== "string" ||
    !metadata.authToken ||
    typeof metadata.runtimeId !== "string"
  )
    throw disconnected();
  const socket = await realpath(endpoint);
  const [parent, target] = await Promise.all([
    stat(path.dirname(socket)),
    stat(socket),
  ]);
  if (
    !target.isSocket() ||
    target.uid !== uid ||
    parent.uid !== uid ||
    parent.mode & 0o077
  )
    throw disconnected();
  return {
    socket,
    authToken: metadata.authToken,
    runtimeId: metadata.runtimeId,
  };
}

export function orcaTransport(
  metadataFile = path.join(
    homedir(),
    "Library/Application Support/Orca/orca-runtime.json",
  ),
) {
  return async (method, params, { mutation = false, timeout = 7000 } = {}) => {
    const endpoint = await runtimeEndpoint(metadataFile).catch(() => {
      throw disconnected();
    });
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      let sent = false;
      let pending = "";
      let size = 0;
      const socket = createConnection(endpoint.socket);
      const unavailable = () =>
        finish(disconnected(sent && mutation ? "uncertain" : "not_submitted"));
      const deadline = setTimeout(unavailable, timeout);
      function finish(error, result) {
        clearTimeout(deadline);
        socket.destroy();
        if (error) reject(error);
        else resolve(result);
      }
      socket.setEncoding("utf8");
      socket.once("error", unavailable);
      socket.once("close", unavailable);
      socket.once("connect", () => {
        sent = true;
        socket.write(
          JSON.stringify({
            id,
            method,
            params,
            authToken: endpoint.authToken,
          }) + "\n",
        );
      });
      socket.on("data", (data) => {
        size += Buffer.byteLength(data);
        if (size > MAX_REPLY_BYTES) return unavailable();
        pending += data;
        let end;
        while ((end = pending.indexOf("\n")) !== -1) {
          let frame;
          try {
            frame = JSON.parse(pending.slice(0, end));
          } catch {
            return unavailable();
          }
          pending = pending.slice(end + 1);
          if (frame?._keepalive) continue;
          if (
            !frame ||
            frame.id !== id ||
            frame._meta?.runtimeId !== endpoint.runtimeId
          )
            return unavailable();
          if (frame.ok === true) return finish(null, frame.result);
          const code = frame.error?.code;
          if (code === "method_not_supported" || code === "method_not_found")
            return finish(
              new OrcaError(
                "当前 Orca 版本不支持此操作。",
                501,
                "orca_unsupported",
              ),
            );
          // Runtime errors may contain filesystem paths, account information and provider messages.
          return finish(
            new OrcaError(
              "Orca 拒绝了该操作，请刷新后查看状态。",
              409,
              "orca_rejected",
              mutation ? "uncertain" : "not_submitted",
            ),
          );
        }
      });
    });
  };
}
