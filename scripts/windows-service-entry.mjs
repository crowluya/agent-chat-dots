import { Console } from "node:console";
import { createWriteStream } from "node:fs";
import { once } from "node:events";

const log = createWriteStream(process.argv[2], { flags: "a", mode: 0o600 });
await once(log, "open");
globalThis.console = new Console({ stdout: log, stderr: log });
try {
  await import("../server/index.mjs");
} catch (error) {
  console.error(error);
  log.end();
  process.exitCode = 1;
}
