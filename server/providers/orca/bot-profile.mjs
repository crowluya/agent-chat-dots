import { OrcaError } from "./transport.mjs";

const soulLimit = 48 * 1024;
const avatarLimit = 2 * 1024 * 1024;
const png = "iVBORw0KGgo";
const option = (value) =>
  typeof value === "string" && value.length <= 512 && !value.includes("\0");
const invalid = () =>
  new OrcaError("请检查 Orca Bot 设置。", 400, "orca_bot_invalid");
const forbidden = () =>
  new OrcaError("无权管理此 Orca Bot。", 403, "orca_bot_forbidden");

// These are the native Orca Bot defaults and choices, including for older Bot records.
const lookCadences = ["every-4h", "every-2h", "twice-daily", "mornings"];
const tidyCadences = ["night", "week"];
const staleChoices = [3, 5, 7, 14, "never"];
const supportsLookAround = (agent) => agent === "claude" || agent === "codex";

function readActivitySettings(bot) {
  const look = bot.lookAround;
  const tidy = bot.tidyUp;
  return {
    lookAround: supportsLookAround(bot.agent)
      ? {
          on: look?.on ?? true,
          every: lookCadences.includes(look?.every) ? look.every : "every-4h",
          weekdaysOnly: look?.weekdaysOnly ?? true,
          focus: look?.focus ?? "",
        }
      : null,
    tidyUp: {
      on: tidy?.on ?? true,
      every: tidyCadences.includes(tidy?.every) ? tidy.every : "night",
    },
    itemsStale: staleChoices.includes(bot.itemsStale) ? bot.itemsStale : 5,
  };
}

function activitySettingPatch(input, validators) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw invalid();
  const entries = Object.entries(input);
  for (const [key, value] of entries) {
    if (!Object.hasOwn(validators, key) || !validators[key](value))
      throw invalid();
  }
  return Object.fromEntries(entries);
}

function activityUpdates(input, agent) {
  const updates = {};
  const boolean = (value) => typeof value === "boolean";
  if (input.lookAround !== undefined) {
    if (!supportsLookAround(agent)) throw invalid();
    updates.lookAround = activitySettingPatch(input.lookAround, {
      on: boolean,
      every: (value) => lookCadences.includes(value),
      weekdaysOnly: boolean,
      focus: (value) =>
        typeof value === "string" &&
        value.length <= 500 &&
        !value.includes("\0"),
    });
    if (updates.lookAround.focus !== undefined)
      updates.lookAround.focus = updates.lookAround.focus.trim();
  }
  if (input.tidyUp !== undefined) {
    updates.tidyUp = activitySettingPatch(input.tidyUp, {
      on: boolean,
      every: (value) => tidyCadences.includes(value),
    });
  }
  if (input.itemsStale !== undefined) {
    if (!staleChoices.includes(input.itemsStale)) throw invalid();
    updates.itemsStale = input.itemsStale;
  }
  return updates;
}

export function botIdentity(bot) {
  return {
    id: bot.id,
    name: bot.name,
    agent: bot.agent,
    paused: bot.paused === true,
    avatar:
      typeof bot.avatar === "string" && bot.avatar.length <= 128
        ? bot.avatar
        : null,
  };
}

function pictureVersion(bot) {
  return {
    revision: bot.avatarRevision ?? 0,
    epoch: bot.avatarRevisionEpoch || null,
  };
}

function soulSignature(content) {
  // Native Orca's two-lane disk baseline signature for files.writeIfUnchanged.
  let hashA = 2166136261;
  let hashB = 84696351;
  for (let i = 0; i < content.length; i++) {
    const code = content.charCodeAt(i);
    hashA = Math.imul(hashA ^ code, 16777619);
    hashB = Math.imul(hashB ^ code, 1099511627);
  }
  return [hashA >>> 0, hashB >>> 0, content.length]
    .map((value) => value.toString(16))
    .join("-");
}

export async function readBotAvatar(paired, bot, runtimeId) {
  if (!bot.avatar?.startsWith("upload:")) return { png: null };
  const data = await paired.call(
    "bots.avatar.read",
    { botId: bot.id },
    runtimeId,
  );
  return {
    png:
      typeof data?.png === "string" &&
      data.png.startsWith(png) &&
      data.png.length <= Math.ceil(avatarLimit / 3) * 4
        ? data.png
        : null,
  };
}

export async function handleBotProfile(
  paired,
  target,
  method,
  action,
  input,
  assertCurrent,
) {
  if (!target.canManageBot) throw forbidden();
  const { runtimeId, botRecord: bot } = target;
  const call = (name, params) => paired.call(name, params, runtimeId);
  const mutate = (name, params) => {
    assertCurrent();
    return paired.call(name, params, runtimeId, {
      mutation: true,
      timeout: 25000,
    });
  };
  const workspace =
    typeof bot.folderWorkspaceId === "string" &&
    /^[a-z0-9_-]{1,128}$/i.test(bot.folderWorkspaceId)
      ? {
          worktree: "id:folder:" + bot.folderWorkspaceId,
          relativePath: "SOUL.md",
        }
      : undefined;
  if (method === "GET") {
    const [soul, choices] = await Promise.all([
      workspace && target.soulWrite
        ? call("files.read", workspace).catch(() => null)
        : null,
      call("bots.agentChoices").catch(() => null),
    ]);
    const content =
      typeof soul?.content === "string" &&
      !soul.truncated &&
      Buffer.byteLength(soul.content) <= soulLimit
        ? soul.content
        : null;
    return {
      bot: botIdentity(bot),
      pictureVersion: pictureVersion(bot),
      agents: Array.isArray(choices?.agents)
        ? [...new Set([bot.agent, ...choices.agents.filter(option)])]
        : [bot.agent],
      launch: {
        model: bot.launch?.model || "",
        effort: bot.launch?.options?.effort || "",
      },
      activity: readActivitySettings(bot),
      soul: content,
      signature: content === null ? null : soulSignature(content),
    };
  }
  if (action === "bot-soul") {
    if (
      !workspace ||
      !target.soulWrite ||
      typeof input.content !== "string" ||
      Buffer.byteLength(input.content) > soulLimit ||
      !/^[a-f0-9]{1,8}-[a-f0-9]{1,8}-[a-f0-9]{1,8}$/.test(input.signature)
    )
      throw invalid();
    const result = await mutate("files.writeIfUnchanged", {
      ...workspace,
      expectedExecutionHostId: "local",
      content: input.content,
      diskPrecondition: {
        expectedSignature: input.signature,
        requireLosslessUtf8: true,
      },
    });
    if (result?.ok !== true)
      throw new OrcaError(
        "SOUL.md 已在 Orca 中变更，请重新打开设置。",
        409,
        "orca_soul_conflict",
      );
    return { accepted: true };
  }
  if (action === "bot-picture") {
    if (
      typeof input.png !== "string" ||
      !input.png.startsWith(png) ||
      input.png.length > Math.ceil(avatarLimit / 3) * 4 ||
      !/^[a-z0-9+/]+={0,2}$/i.test(input.png)
    )
      throw invalid();
    const version = pictureVersion(bot);
    if (input.revision !== version.revision || input.epoch !== version.epoch)
      throw new OrcaError(
        "Bot 头像已变更，请重新打开设置。",
        409,
        "orca_picture_conflict",
      );
    const result = await mutate("bots.avatar.upload", {
      botId: bot.id,
      png: input.png,
      expectedAvatarRevision: version.revision,
      ...(version.epoch && { expectedAvatarEpoch: version.epoch }),
    });
    if (result?.bot?.id !== bot.id) throw invalid();
    return {
      bot: botIdentity(result.bot),
      pictureVersion: pictureVersion(result.bot),
    };
  }
  const updates = {};
  if (input.name !== undefined) {
    if (
      typeof input.name !== "string" ||
      !input.name.trim() ||
      input.name.trim().length > 64 ||
      /\p{Cc}/u.test(input.name)
    )
      throw invalid();
    updates.name = input.name.trim();
  }
  if (input.paused !== undefined) {
    if (typeof input.paused !== "boolean") throw invalid();
    updates.paused = input.paused;
  }
  if (input.agent !== undefined && input.agent !== bot.agent) {
    const choices = await call("bots.agentChoices");
    if (
      !Array.isArray(choices?.agents) ||
      !choices.agents.includes(input.agent)
    )
      throw invalid();
    updates.agent = input.agent;
  }
  if (input.model !== undefined || input.effort !== undefined) {
    if (!option(input.model) || !option(input.effort)) throw invalid();
    const modelChanged =
      updates.agent || input.model !== (bot.launch?.model || "");
    const options = modelChanged ? {} : { ...bot.launch?.options };
    if (input.effort) options.effort = input.effort;
    else delete options.effort;
    updates.launch =
      input.model || Object.keys(options).length
        ? {
            ...(input.model && { model: input.model }),
            ...(Object.keys(options).length && { options }),
          }
        : null;
  }
  Object.assign(updates, activityUpdates(input, updates.agent ?? bot.agent));
  if (!Object.keys(updates).length)
    return { bot: botIdentity(bot), activity: readActivitySettings(bot) };
  const result = await mutate("bots.update", { botId: bot.id, updates });
  if (result?.bot?.id !== bot.id) throw invalid();
  return {
    bot: botIdentity(result.bot),
    activity: readActivitySettings(result.bot),
  };
}
