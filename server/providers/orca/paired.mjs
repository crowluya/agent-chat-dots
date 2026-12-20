import { fileStatOptions, isPrivateFile } from "./private-files.mjs";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { OrcaError } from "./transport.mjs";

const workerPath = fileURLToPath(
  new URL("./paired-worker.cjs", import.meta.url),
);

function unavailable(sent = false) {
  return new OrcaError(
    "Orca 配对通道暂时不可用。",
    503,
    "orca_pairing",
    sent ? "uncertain" : "not_submitted",
  );
}

export async function readPairing(filePath) {
  const file = await open(filePath);
  try {
    const info = await file.stat(fileStatOptions);
    if (!isPrivateFile(filePath, info) || info.size > 16384)
      throw unavailable();
    const url = new URL((await file.readFile("utf8")).trim());
    if (url.protocol !== "orca:" || url.hostname !== "pair")
      throw unavailable();
    const code = url.searchParams.get("code") || url.hash.slice(1);
    const offer = JSON.parse(Buffer.from(code, "base64url").toString("utf8"));
    const endpoint = new URL(offer.endpoint);
    if (
      offer.scope !== "runtime" ||
      !["ws:", "wss:"].includes(endpoint.protocol) ||
      !["127.0.0.1", "[::1]"].includes(endpoint.hostname) ||
      !endpoint.port ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash ||
      typeof offer.deviceToken !== "string" ||
      !offer.deviceToken ||
      typeof offer.publicKeyB64 !== "string" ||
      Buffer.from(offer.publicKeyB64, "base64").length !== 32
    )
      throw unavailable();
    return {
      endpoint: endpoint.href,
      deviceToken: offer.deviceToken,
      publicKeyB64: offer.publicKeyB64,
    };
  } finally {
    await file.close();
  }
}

export class OrcaPaired {
  constructor(connection, executable = process.execPath) {
    this.connection = connection;
    this.executable = executable;
    this.channels = new Map();
  }

  start() {
    if (this.closed) throw unavailable();
    if (this.worker?.connected) return this.worker;
    const worker = spawn(this.executable, [workerPath], {
      env: {
        ...(process.platform === "win32" && {
          SystemRoot: process.env.SystemRoot,
        }),
        PATH: process.env.PATH,
        LANG: process.env.LANG,
      },
      windowsHide: true,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    this.worker = worker;
    const disconnected = () => {
      if (this.worker === worker) this.worker = undefined;
      for (const channel of this.channels.values())
        if (channel.worker === worker) channel.fail(true);
    };
    worker.on("message", (message) => {
      const channel = this.channels.get(message.id);
      if (!channel || channel.worker !== worker) return;
      if (message.type === "error") channel.fail(message.sent === true);
      else channel.receive(message);
    });
    worker.once("error", disconnected);
    worker.once("exit", disconnected);
    worker.once("disconnect", disconnected);
    worker.send({ type: "init", connection: this.connection }, (error) => {
      if (error) worker.kill();
    });
    return worker;
  }

  channel(method, params, runtimeId, options, receive, reject) {
    if (this.channels.size >= 96 || !runtimeId) throw unavailable();
    const worker = this.start();
    const id = randomUUID();
    const { signal, stream, mutation, timeout = 10000 } = options;
    const close = (stopWorker = true) => {
      if (!this.channels.delete(id)) return;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (stopWorker && worker.connected)
        worker.send({ type: "close", id }, () => {});
    };
    const abort = () => {
      close();
      reject(signal.reason);
    };
    const fail = (sent) => {
      close();
      reject(unavailable(mutation === true && sent));
    };
    const timer = setTimeout(() => fail(true), timeout + 1000);
    this.channels.set(id, {
      worker,
      fail,
      receive: (frame) => {
        clearTimeout(timer);
        if (!frame.ok) {
          close();
          if (
            method === "bots.groups.send" &&
            frame.code === "groupChangedBeforeSend"
          )
            return reject(
              new OrcaError(
                "群成员已更新，请核对后重新发送。",
                409,
                "orca_group_revision",
              ),
            );
          return reject(
            new OrcaError(
              "Orca 拒绝了该操作，请刷新后查看状态。",
              409,
              "orca_paired_request",
              mutation ? "uncertain" : "not_submitted",
            ),
          );
        }
        if (!stream) close(false);
        receive(frame.result);
      },
    });
    if (signal?.aborted) abort();
    else {
      signal?.addEventListener("abort", abort, { once: true });
      worker.send(
        { type: "open", id, method, params, runtimeId, timeout, stream },
        (error) => {
          if (error && this.channels.has(id)) fail(false);
        },
      );
    }
    return close;
  }

  call(method, params, runtimeId, options = {}) {
    return new Promise((resolve, reject) =>
      this.channel(method, params, runtimeId, options, resolve, reject),
    );
  }

  subscribe(method, params, runtimeId, signal, receive, reject) {
    return this.channel(
      method,
      params,
      runtimeId,
      { signal, stream: true },
      receive,
      reject,
    );
  }

  close() {
    this.closed = true;
    if (this.worker?.connected) this.worker.disconnect();
  }
}
