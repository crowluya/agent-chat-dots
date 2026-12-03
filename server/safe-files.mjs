import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const helper = fileURLToPath(new URL("./safe-files.py", import.meta.url));
const failure = (status = 403) =>
  Object.assign(
    Error(
      status === 409
        ? "文件发生变化，请刷新后重试"
        : "路径无法安全读取或授权目录已变化",
    ),
    { status },
  );
export function safeProcess(request, signal) {
  signal?.throwIfAborted();
  const child = spawn(
    process.env.APP_FILES_PYTHON ||
      (process.platform === "win32" ? "python" : "python3"),
    ["-I", helper],
    { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
  );
  let error = "";
  const timeout = setTimeout(() => child.kill(), 15000);
  const cancel = () => child.kill();
  signal?.addEventListener("abort", cancel, { once: true });
  child.stderr.on("data", (b) => {
    if (error.length < 40) error += b;
  });
  const done = new Promise((resolve, reject) => {
    child.once("error", () =>
      reject(
        Object.assign(Error("文件读取服务无法启动，请检查 Python 3"), {
          status: 503,
        }),
      ),
    );
    child.once("close", (code) => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", cancel);
      code === 0
        ? resolve()
        : reject(failure(error.includes("409") ? 409 : 403));
    });
  });
  done.catch(() => {});
  child.stdin.on("error", () => {});
  child.stdin.write(JSON.stringify(request) + "\n");
  return { child, done };
}
export async function safeQuery(request, signal) {
  const { child, done } = safeProcess(request, signal);
  child.stdin.end();
  const chunks = [];
  let size = 0;
  try {
    for await (const b of child.stdout) {
      size += b.length;
      if (size > 16 * 1024 * 1024) throw failure(413);
      chunks.push(b);
    }
    await done;
    signal?.throwIfAborted();
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    child.kill();
    await done.catch(() => {});
  }
}
