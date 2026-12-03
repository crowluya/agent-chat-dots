import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const run = promisify(execFile),
  root = path.dirname(fileURLToPath(import.meta.url));
const lock = JSON.parse(await fs.readFile(path.join(root, "baseline.json")));
const baseline = lock.sourceCommit,
  nativeImage = lock.baseImage;
const checkout = process.argv[2];
if (!checkout)
  throw Error(
    "Pass the patched, locked native source checkout; this command creates its own temporary database.",
  );
const server = path.resolve(checkout, "server");
if (
  (
    await run("git", ["-C", path.resolve(checkout), "rev-parse", "HEAD"])
  ).stdout.trim() !== baseline
)
  throw Error("Handler verification requires the locked v0.8.2 source");
const imageRevision = (
  await run("docker", [
    "image",
    "inspect",
    nativeImage,
    "--format",
    '{{index .Config.Labels "org.opencontainers.image.revision"}}',
  ])
).stdout.trim();
if (imageRevision !== baseline)
  throw Error("Native migration image does not match v0.8.2 source");
for (const file of [
  "usage_hourly.go",
  "usage_hourly_window.go",
  "usage_hourly_test.go",
  "usage_hourly_window_test.go",
])
  if (
    !Buffer.from(
      await fs.readFile(path.join(server, "internal/handler", file)),
    ).equals(await fs.readFile(path.join(root, file)))
  )
    throw Error("Native test source differs from bundle");
const docker = async (args) =>
  (
    await run("docker", args, { timeout: 240000, maxBuffer: 4 * 1024 * 1024 })
  ).stdout.trim();
let cid;
try {
  cid = await docker([
    "run",
    "--rm",
    "--name",
    `acs-hourly-handler-${Date.now()}`,
    "--label",
    "acs-hourly-test=true",
    "--tmpfs",
    "/var/lib/postgresql/data:rw",
    "-p",
    "127.0.0.1::5432",
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    "POSTGRES_DB=acs_hourly",
    "-d",
    lock.testPostgresImage,
  ]);
  const deadline = Date.now() + 25000;
  while (true) {
    try {
      await docker([
        "exec",
        cid,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
      ]);
      break;
    } catch (e) {
      if (Date.now() > deadline) throw e;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  const port = (await docker(["port", cid, "5432/tcp"])).match(
    /127\.0\.0\.1:(\d+)/,
  )?.[1];
  if (!port) throw Error("Disposable database port missing");
  await docker([
    "run",
    "--rm",
    "--network",
    `container:${cid}`,
    "--entrypoint",
    "/app/migrate",
    "-e",
    "DATABASE_URL=postgres://postgres@127.0.0.1:5432/acs_hourly?sslmode=disable",
    nativeImage,
    "up",
  ]);
  const result = await run(
    "go",
    [
      "test",
      "-count=1",
      "-v",
      "./internal/handler",
      "-run",
      "^(TestDashboardUsageHourly.*|TestHourlyUsageWindow|TestGetConfig.*)$",
    ],
    {
      cwd: server,
      env: {
        ...process.env,
        DATABASE_URL: `postgres://postgres@127.0.0.1:${port}/acs_hourly?sslmode=disable`,
      },
      timeout: 240000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  if (
    !result.stdout.includes("--- PASS: TestDashboardUsageHourlySelectedDay") ||
    !result.stdout.includes("--- PASS: TestHourlyUsageWindow") ||
    !result.stdout.includes(
      "--- PASS: TestDashboardUsageHourlyRuntimeVisibility",
    ) ||
    !result.stdout.includes("--- PASS: TestDashboardUsageHourlyCalendarDays") ||
    !result.stdout.includes(
      "--- PASS: TestDashboardUsageHourlyRangeMatchesDaily",
    ) ||
    !result.stdout.includes("--- PASS: TestDashboardUsageHourlyCapability") ||
    result.stdout.includes("Skipping tests:") ||
    result.stdout.includes("--- SKIP:")
  )
    throw Error("Native handler tests did not actually execute");
  console.log(result.stdout.trim());
  console.log(
    JSON.stringify({
      nativeHandlerTests: (result.stdout.match(/^--- PASS:/gm) || []).length,
      isolatedMigratedPostgres: true,
      realNativeAuthAndQuery: true,
      existingServicesChanged: false,
    }),
  );
} catch (e) {
  console.error(e.stderr || e.stdout || e.message);
  process.exitCode = 1;
} finally {
  if (cid) await docker(["stop", "--time", "5", cid]);
}
