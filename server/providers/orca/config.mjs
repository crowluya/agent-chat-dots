import { OrcaPaired, readPairing } from "./paired.mjs";
import { open } from "node:fs/promises";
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

export async function readOrcaConfig(configPath, stateDir) {
  try {
    const file = await open(configPath);
    let config;
    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.uid !== process.getuid?.() ||
        stat.mode & 0o077 ||
        stat.size > 65536
      )
        throw Error("unsafe config");
      config = JSON.parse(await file.readFile("utf8"));
    } finally {
      await file.close();
    }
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
    return new OrcaChat({
      grants: config.grants,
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
