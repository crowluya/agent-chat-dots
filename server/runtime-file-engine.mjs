import path from "node:path";
import { realpath, lstat } from "node:fs/promises";
import { safeQuery } from "./safe-files.mjs";
import { protectedComputerPath } from "./file-access-policy.mjs";

export const fileError = (status, message) =>
  Object.assign(Error(message), { status });
const blocked =
  /^(?:\.git|\.ssh|\.aws|\.gnupg|\.codex|\.claude|\.multica|\.local|\.config|\.docker|\.kube|\.azure|\.netrc|\.npmrc|\.pypirc|\.git-credentials|auth\.json|credentials\.json|\.env(?:\..*)?|id_rsa(?:\..*)?|id_ed25519(?:\..*)?|.*\.(?:pem|key|p12|pfx))$/i;
export function relativeFile(value = "") {
  if (
    typeof value !== "string" ||
    value.length > 2048 ||
    /[\\\x00-\x1f\x7f]/.test(value) ||
    path.posix.isAbsolute(value) ||
    /^[A-Za-z]:/.test(value) ||
    value
      .split("/")
      .some(
        (p) =>
          /[:]|[. ]$/.test(p) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p),
      )
  )
    throw fileError(400, "文件路径无效");
  const parts = value.split("/").filter(Boolean);
  if (parts.some((part) => part === "." || part === ".." || blocked.test(part)))
    throw fileError(403, "该路径不在允许浏览的范围内");
  return parts.join("/");
}
const inside = (root, candidate) => {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (!path.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(".." + path.sep))
  );
};
const identities = new Map();

export class RuntimeFileEngine {
  constructor(roots) {
    this.roots = roots;
  }
  async resolve(rootID, value = "") {
    const root = this.roots.find((r) => r.id === rootID);
    if (!root || !path.isAbsolute(root.path))
      throw fileError(403, "未授权的项目目录");
    const rel = relativeFile(value);
    const computer = root.access_scope === "computer";
    if (path.resolve(root.path) === path.parse(root.path).root && !computer)
      throw fileError(403, "磁盘根目录需要整台电脑只读授权");
    if (
      computer &&
      (protectedComputerPath(path.resolve(root.path, rel)) ||
        protectedComputerPath("/" + rel))
    )
      throw fileError(403, "凭据、系统保护或临时目录不允许浏览");
    const configured = await lstat(root.path).catch(() => {
      throw fileError(404, "项目目录不存在或无法访问");
    });
    if (configured.isSymbolicLink())
      throw fileError(403, "授权根目录不能是符号链接");
    const base = await realpath(root.path).catch(() => {
      throw fileError(404, "项目目录不存在或无法访问");
    });
    const identityStat = await lstat(base, { bigint: true });
    const identity = `${identityStat.dev}:${identityStat.ino}`;
    if (root.identity && root.identity !== identity)
      throw fileError(409, "授权目录已被替换，请重新确认授权");
    const previous = identities.get(root.path);
    if (previous && (previous.base !== base || previous.identity !== identity))
      throw fileError(409, "授权根目录已变化，请重新配置");
    identities.set(root.path, { base, identity });
    let candidate = base;
    for (const part of rel.split("/").filter(Boolean)) {
      candidate = path.join(candidate, part);
      const info = await lstat(candidate).catch(() => {
        throw fileError(404, "文件不存在或无法访问");
      });
      if (info.isSymbolicLink())
        throw fileError(403, "为保持目录边界，第一版不跟随符号链接");
    }
    const canonical = await realpath(candidate).catch(() => {
      throw fileError(404, "文件不存在或无法访问");
    });
    if (!inside(base, canonical)) throw fileError(403, "文件超出授权目录");
    if (computer && protectedComputerPath(canonical))
      throw fileError(403, "凭据、系统保护或临时目录不允许浏览");
    return {
      root,
      base,
      path: canonical,
      relative: rel,
      rootIdentity: identity,
    };
  }
  async query(data, signal) {
    if (!["list", "preview"].includes(data.action))
      throw fileError(400, "不支持的文件操作");
    if (process.platform === "win32")
      throw fileError(503, "此版本尚未启用 Windows 文件访问");
    const entry = await this.resolve(data.root_id, data.path || "");
    if (
      data.access_scope === "computer" &&
      entry.root.access_scope !== "computer"
    )
      throw fileError(409, "电脑端尚未登记整台电脑只读访问");
    if (data.root_identity && data.root_identity !== entry.rootIdentity)
      throw fileError(409, "授权目录已被替换，请重新确认授权");
    const result = JSON.parse(
      await safeQuery(
        {
          root: entry.base,
          path: entry.relative,
          rootIdentity: entry.rootIdentity,
          action: data.action,
          expectedVersion: data.version,
        },
        signal,
      ),
    );
    if (result.error)
      throw fileError(
        result.error,
        result.error === 409
          ? "文件或目录已变化，请刷新重试"
          : result.error === 413
            ? "目录超过 20000 项，请缩小授权目录范围"
            : "只允许预览普通文件",
      );
    if (data.action === "preview")
      return {
        ...result,
        path: entry.relative,
        filename: path.basename(entry.path),
        kind: /\.(?:md|markdown)$/i.test(entry.relative) ? "markdown" : "text",
      };
    const visible = result.entries
      .filter((x) => {
        try {
          relativeFile(x.name);
          if (
            entry.root.access_scope === "computer" &&
            (protectedComputerPath(path.join(entry.path, x.name)) ||
              protectedComputerPath(
                path.posix.join("/", entry.relative, x.name),
              ))
          )
            return false;
          return true;
        } catch {
          return false;
        }
      })
      .sort(
        (a, b) =>
          Number(b.kind === "directory") - Number(a.kind === "directory") ||
          a.name.localeCompare(b.name),
      );
    const offset = data.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 20000)
      throw fileError(400, "目录分页无效");
    const entries = visible.slice(offset, offset + 200).map((x) => ({
      ...x,
      path: [entry.relative, x.name].filter(Boolean).join("/"),
    }));
    return {
      path: entry.relative,
      entries,
      version: result.version,
      total: visible.length,
      next_offset:
        offset + entries.length < visible.length
          ? offset + entries.length
          : null,
    };
  }
}
