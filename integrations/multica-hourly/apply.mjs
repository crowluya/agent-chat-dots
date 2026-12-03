import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
const lock = JSON.parse(
  await fs.readFile(new URL("./baseline.json", import.meta.url)),
);
const baseline = lock.sourceCommit;
const target = process.argv[2];
if (!target)
  throw Error(
    "Usage: node integrations/multica-hourly/apply.mjs <clean-source-checkout> [--apply]",
  );
const root = path.resolve(target);
const git = (args) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
if (git(["rev-parse", "HEAD"]) !== baseline || git(["status", "--porcelain"]))
  throw Error(
    "Requires a clean checkout at the locked Multica v0.8.2 source commit",
  );
const routerPath = path.join(root, "server/cmd/server/router.go");
const router = await fs.readFile(routerPath, "utf8");
const needle = 'r.Get("/usage/daily", h.GetDashboardUsageDaily)';
if (
  router.split(needle).length !== 2 ||
  router.includes("GetDashboardUsageHourly")
)
  throw Error("Unexpected route source");
const configPath = path.join(root, "server/internal/handler/config.go");
const config = await fs.readFile(configPath, "utf8");
const field = 'ServerVersion string `json:"server_version,omitempty"`';
const initializer = "config := AppConfig{";
if (
  config.split(field).length !== 2 ||
  config.split(initializer).length !== 2 ||
  config.includes("SelectedDayHourlyUsageSupported")
)
  throw Error("Unexpected config source");
const files = [
  "usage_hourly.go",
  "usage_hourly_window.go",
  "usage_hourly_window_test.go",
  "usage_hourly_test.go",
];
for (const file of files) {
  const destination = path.join(root, "server/internal/handler", file);
  try {
    await fs.access(destination);
    throw Error("Refusing to overwrite " + destination);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
}
if (process.argv.includes("--apply")) {
  const bundle = path.dirname(fileURLToPath(import.meta.url));
  for (const file of files)
    await fs.copyFile(
      path.join(bundle, file),
      path.join(root, "server/internal/handler", file),
    );
  await fs.writeFile(
    configPath,
    config
      .replace(
        field,
        field +
          '\n\tSelectedDayHourlyUsageSupported bool `json:"selected_day_hourly_usage_supported"`',
      )
      .replace(
        initializer,
        initializer + "\n\t\tSelectedDayHourlyUsageSupported: true,",
      ),
  );
  await fs.writeFile(
    routerPath,
    router.replace(
      needle,
      needle + '\n\t\t\t\tr.Get("/usage/hourly", h.GetDashboardUsageHourly)',
    ),
  );
  execFileSync("gofmt", [
    "-w",
    routerPath,
    configPath,
    ...files.map((file) => path.join(root, "server/internal/handler", file)),
  ]);
}
console.log(
  JSON.stringify({
    baseline,
    applied: process.argv.includes("--apply"),
    files: files.length + 2,
    databaseChanges: false,
    serviceChanges: false,
  }),
);
