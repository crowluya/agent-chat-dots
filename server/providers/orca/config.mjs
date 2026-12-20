import { fileStatOptions, isPrivateFile } from "./private-files.mjs";
import { OrcaPaired, readPairing } from "./paired.mjs";
import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import path from "node:path";
import { OrcaChat } from "./chat.mjs";
import { orcaTransport } from "./transport.mjs";

const identity = (value) =>
  typeof value === "string" && /^[a-f0-9-]{36}$/i.test(value);
const identifiers = (values) =>
  Array.isArray(values) &&
  values.every(
    (value) =>
      typeof value === "string" && value.length > 0 && value.length <= 160,
  );

function configReader(configPath) {
  let revision, cached;
  return () => {
    const fd = openSync(configPath, "r");
    try {
      const stat = fstatSync(fd, fileStatOptions);
      if (!isPrivateFile(configPath, stat) || stat.size > 65536)
        throw Error("unsafe config");
      const next = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs ?? stat.mtimeMs}:${stat.ctimeNs ?? stat.ctimeMs}`;
      if (next === revision) return cached;
      const config = JSON.parse(
        readFileSync(fd, "utf8").replace(/^\uFEFF/, ""),
      );
      validateConfig(config);
      revision = next;
      cached = config;
      return config;
    } finally {
      closeSync(fd);
    }
  };
}

function validateConfig(config) {
  const seen = new Set();
  if (!Array.isArray(config.grants)) throw Error("invalid grants");
  for (const grant of config.grants) {
    const scope = JSON.stringify([grant.userId, grant.workspaceId]);
    if (
      !identity(grant.userId) ||
      !identity(grant.workspaceId) ||
      seen.has(scope) ||
      !identifiers(grant.projectIds) ||
      (grant.createBots !== undefined &&
        typeof grant.createBots !== "boolean") ||
      !identifiers(grant.botIds ?? []) ||
      !identifiers(grant.groupIds ?? []) ||
      !identifiers(grant.manageBotIds ?? []) ||
      (grant.manageBotIds ?? []).some(
        (botId) => !(grant.botIds ?? []).includes(botId),
      )
    )
      throw Error("invalid grant");
    seen.add(scope);
  }
  if (
    config.metadataFile !== undefined &&
    (typeof config.metadataFile !== "string" ||
      !path.isAbsolute(config.metadataFile))
  )
    throw Error("invalid path");
  if (
    config.pairingFile !== undefined &&
    (typeof config.pairingFile !== "string" ||
      !path.isAbsolute(config.pairingFile))
  )
    throw Error("invalid pairing path");
}

export async function readOrcaConfig(configPath, stateDir) {
  try {
    const read = configReader(configPath);
    const config = read();
    const denied = [];
    return new OrcaChat({
      grants: config.grants,
      readGrants: () => {
        try {
          return read().grants;
        } catch {
          return denied;
        }
      },
      statePath: path.join(stateDir, "orca-chats.sqlite"),
      rpc: orcaTransport(config.metadataFile),
      paired: config.pairingFile
        ? new OrcaPaired(await readPairing(config.pairingFile))
        : undefined,
    });
  } catch {
    throw Error(
      "APP_ORCA_CONFIG 必须是服务账户拥有的私有 JSON 文件，且包含有效的 Orca 授权。",
    );
  }
}
