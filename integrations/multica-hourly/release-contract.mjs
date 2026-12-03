export function validateHourlyImage(base, image, lock, bundleHash) {
  const labels = image.Config?.Labels || {};
  const originalLayers = base.RootFS?.Layers || [];
  if (
    base.Id !== lock.baseImage ||
    !originalLayers.length ||
    originalLayers.some((layer, i) => image.RootFS?.Layers?.[i] !== layer)
  )
    throw Error("Hourly release must extend the locked native image");
  if (
    labels["ai.agent-chat-sol.hourly.extension"] !== lock.extension ||
    labels["ai.agent-chat-sol.hourly.baseline"] !== lock.sourceCommit ||
    labels["ai.agent-chat-sol.hourly.bundle"] !== bundleHash
  )
    throw Error(
      "Hourly extension attestation missing or mismatched; refusing stock/unknown image",
    );
  for (const field of [
    "Entrypoint",
    "Cmd",
    "WorkingDir",
    "Env",
    "User",
    "ExposedPorts",
    "Volumes",
  ])
    if (
      JSON.stringify(image.Config?.[field]) !==
      JSON.stringify(base.Config?.[field])
    )
      throw Error(
        "Hourly image changed native runtime configuration: " + field,
      );
}

export function validateHourlyCapability(config) {
  if (config?.backendCompatibility?.selectedDayHourlyUsageSupported !== true)
    throw Error(
      "Selected-day hourly capability is missing; backend upgrade did not preserve the extension",
    );
}

export function validateRunningHourlyRelease(container, manifest, compose) {
  if (container?.State?.Running !== true || container.Image !== manifest.image)
    throw Error("Running backend does not match the attested hourly release");
  if (
    compose?.services?.backend?.image !== manifest.imageTag ||
    compose.services.backend.pull_policy !== "never" ||
    compose["x-agent-chat-sol-hourly"]?.imageId !== manifest.image
  )
    throw Error("Active Compose configuration does not pin the hourly release");
}
