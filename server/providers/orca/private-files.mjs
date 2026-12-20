import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export const fileStatOptions = { bigint: process.platform === "win32" };

export function isPrivateFile(file, info) {
  if (!info.isFile()) return false;
  if (process.platform === "win32")
    return require("./windows-access.cjs").isPrivate(file, info);
  return info.uid === process.getuid() && !(info.mode & 0o077);
}
