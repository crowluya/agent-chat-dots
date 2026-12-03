// Read-only release gate. Uses image metadata and the product's public
// diagnostic endpoint, never native account credentials or database access.
import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import {
  validateHourlyImage,
  validateHourlyCapability,
  validateRunningHourlyRelease,
} from "./release-contract.mjs";
const manifest = JSON.parse(await fs.readFile(process.argv[2], "utf8"));
const lock = JSON.parse(
  await fs.readFile(new URL("./baseline.json", import.meta.url)),
);
const inspect = (image) =>
  JSON.parse(
    execFileSync("docker", ["image", "inspect", image], { encoding: "utf8" }),
  )[0];
validateHourlyImage(
  inspect(lock.baseImage),
  inspect(manifest.image),
  lock,
  manifest.bundleHash,
);
const current = JSON.parse(
  execFileSync("docker", ["inspect", "multica-backend-1"], {
    encoding: "utf8",
  }),
)[0];
const compose = JSON.parse(
  await fs.readFile(
    current.Config.Labels["com.docker.compose.project.config_files"],
    "utf8",
  ),
);
validateRunningHourlyRelease(current, manifest, compose);
const appOrigin = process.env.APP_HTTPS_ORIGIN || manifest.appOrigin;
if (!appOrigin)
  throw Error("Set APP_HTTPS_ORIGIN to the application entry point");
const endpoint = new URL("/app/config", appOrigin);
const response = await fetch(endpoint, { signal: AbortSignal.timeout(5000) });
if (!response.ok) throw Error("Application diagnostic endpoint unavailable");
validateHourlyCapability(await response.json());
console.log(
  JSON.stringify({
    imageAttested: true,
    runningImageVerified: true,
    composePinned: true,
    selectedDayHourlyUsageSupported: true,
    readOnly: true,
  }),
);
