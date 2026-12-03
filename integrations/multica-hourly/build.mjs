import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { validateHourlyImage } from "./release-contract.mjs";
const bundle = path.dirname(new URL(import.meta.url).pathname);
const lock = JSON.parse(await fs.readFile(path.join(bundle, "baseline.json")));
const source = path.resolve(process.argv[2]),
  output = path.resolve(process.argv[3]);
const git = (args) =>
  execFileSync("git", args, { cwd: source, encoding: "utf8" }).trim();
if (git(["rev-parse", "HEAD"]) !== lock.sourceCommit)
  throw Error("Native source baseline changed");
const files = [
  "usage_hourly.go",
  "usage_hourly_window.go",
  "usage_hourly_test.go",
  "usage_hourly_window_test.go",
];
const hash = createHash("sha256");
for (const name of [...files, "apply.mjs", "baseline.json"]) {
  const bytes = await fs.readFile(path.join(bundle, name));
  hash.update(name);
  hash.update(bytes);
  if (
    files.includes(name) &&
    !bytes.equals(
      await fs.readFile(path.join(source, "server/internal/handler", name)),
    )
  )
    throw Error("Applied source differs from tested bundle");
}
const allowed = [
  "server/cmd/server/router.go",
  "server/internal/handler/config.go",
  ...files.map((name) => "server/internal/handler/" + name),
];
const changed = git(["diff", "--name-only", lock.sourceCommit, "--", "server"])
  .split("\n")
  .filter(Boolean);
if (changed.some((name) => !allowed.includes(name)))
  throw Error("Unrelated native changes; refusing build");
const inspect = (id) =>
  JSON.parse(
    execFileSync("docker", ["image", "inspect", id], { encoding: "utf8" }),
  )[0];
const base = inspect(lock.baseImage);
if (
  base.Config.Labels["org.opencontainers.image.revision"] !== lock.sourceCommit
)
  throw Error("Base image/source mismatch");
await fs.mkdir(path.join(output, "build"), { recursive: true, mode: 0o700 });
const build = path.join(output, "build"),
  bundleHash = hash.digest("hex");
execFileSync(
  "go",
  [
    "build",
    "-ldflags",
    `-s -w -X main.version=${lock.version} -X main.commit=${lock.sourceCommit}`,
    "-o",
    path.join(build, "server"),
    "./cmd/server",
  ],
  {
    cwd: path.join(source, "server"),
    env: {
      ...process.env,
      GOTOOLCHAIN: "go1.27.3",
      GOOS: "linux",
      GOARCH: "arm64",
      CGO_ENABLED: "0",
    },
    stdio: "inherit",
  },
);
const imageTag = `agent-chat-sol/multica-hourly:${lock.version}-${bundleHash.slice(0, 12)}`;
const baseTag = `agent-chat-sol/multica-hourly-base:${lock.version}`;
execFileSync("docker", ["tag", lock.baseImage, baseTag]);
await fs.writeFile(
  path.join(build, "Dockerfile"),
  `FROM ${baseTag}\nCOPY --chmod=0755 server /app/server\nLABEL ai.agent-chat-sol.hourly.extension="${lock.extension}" ai.agent-chat-sol.hourly.baseline="${lock.sourceCommit}" ai.agent-chat-sol.hourly.bundle="${bundleHash}"\n`,
);
await fs.writeFile(
  path.join(build, ".dockerignore"),
  "*\n!Dockerfile\n!server\n",
);
execFileSync(
  "docker",
  ["build", "--network=none", "--pull=false", "-t", imageTag, build],
  { stdio: "inherit" },
);
const image = inspect(imageTag);
validateHourlyImage(base, image, lock, bundleHash);
const binarySha256 = createHash("sha256")
  .update(await fs.readFile(path.join(build, "server")))
  .digest("hex");
const manifest = {
  schema: 1,
  version: lock.version,
  sourceCommit: lock.sourceCommit,
  extension: lock.extension,
  bundleHash,
  binarySha256,
  image: image.Id,
  imageTag,
  baseImage: base.Id,
  ...(process.env.APP_HTTPS_ORIGIN
    ? { appOrigin: new URL(process.env.APP_HTTPS_ORIGIN).origin }
    : {}),
  builtAt: new Date().toISOString(),
  databaseChanges: false,
};
await fs.writeFile(
  path.join(output, "manifest.json"),
  JSON.stringify(manifest, null, 2) + "\n",
  { mode: 0o600 },
);
console.log(JSON.stringify(manifest));
