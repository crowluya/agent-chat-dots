import test from "node:test";
import assert from "node:assert/strict";
import {
  validateHourlyImage,
  validateHourlyCapability,
  validateRunningHourlyRelease,
} from "../integrations/multica-hourly/release-contract.mjs";
const lock = {
  baseImage: "base-id",
  sourceCommit: "source-commit",
  extension: "single-day-hourly-v1",
};
const base = {
  Id: "base-id",
  RootFS: { Layers: ["native", "migrations"] },
  Config: {
    Entrypoint: ["./entrypoint.sh"],
    Env: ["PATH=/app"],
    WorkingDir: "/app",
  },
};
const candidate = {
  Id: "candidate-id",
  RootFS: { Layers: ["native", "migrations", "hourly-server"] },
  Config: {
    ...base.Config,
    Labels: {
      "ai.agent-chat-sol.hourly.extension": lock.extension,
      "ai.agent-chat-sol.hourly.baseline": lock.sourceCommit,
      "ai.agent-chat-sol.hourly.bundle": "bundle-hash",
    },
  },
};
test("hourly upgrade gate rejects the historical stock-image replacement and mismatched builds", () => {
  validateHourlyImage(base, candidate, lock, "bundle-hash");
  assert.throws(
    () => validateHourlyImage(base, base, lock, "bundle-hash"),
    /attestation/,
  );
  for (const mutate of [
    (c) => (c.Config.Labels["ai.agent-chat-sol.hourly.bundle"] = "old"),
    (c) =>
      (c.Config.Labels["ai.agent-chat-sol.hourly.baseline"] = "new-unreviewed"),
    (c) => (c.RootFS.Layers[0] = "unrelated"),
    (c) => c.Config.Env.push("DATABASE_URL=changed"),
  ]) {
    const changed = structuredClone(candidate);
    mutate(changed);
    assert.throws(() =>
      validateHourlyImage(base, changed, lock, "bundle-hash"),
    );
  }
});

test("upgrade gate inspects the running image and active Compose pin, even when old artifacts remain cached", () => {
  const manifest = { image: "candidate-id", imageTag: "hourly:version" };
  const current = { Image: manifest.image, State: { Running: true } };
  const compose = {
    services: { backend: { image: manifest.imageTag, pull_policy: "never" } },
    "x-agent-chat-sol-hourly": { imageId: manifest.image },
  };
  validateRunningHourlyRelease(current, manifest, compose);
  assert.throws(
    () =>
      validateRunningHourlyRelease(
        { ...current, Image: "stock-image" },
        manifest,
        compose,
      ),
    /Running backend/,
  );
  assert.throws(
    () =>
      validateRunningHourlyRelease(
        { ...current, State: { Running: false } },
        manifest,
        compose,
      ),
    /Running backend/,
  );
  const unpinned = structuredClone(compose);
  unpinned.services.backend.image = "official:next";
  assert.throws(
    () => validateRunningHourlyRelease(current, manifest, unpinned),
    /Compose/,
  );
});
test("hourly upgrade gate requires the explicit compiled route capability", () => {
  validateHourlyCapability({
    backendCompatibility: { selectedDayHourlyUsageSupported: true },
  });
  for (const value of [
    null,
    {},
    { backendCompatibility: {} },
    { backendCompatibility: { selectedDayHourlyUsageSupported: "true" } },
    { backendCompatibility: { selectedDayHourlyUsageSupported: false } },
  ])
    assert.throws(
      () => validateHourlyCapability(value),
      /capability is missing/,
    );
});
