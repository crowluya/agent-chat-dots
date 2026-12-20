import { fileStatOptions, isPrivateFile } from "./private-files.mjs";
import {
  botIdentity,
  handleBotProfile,
  readBotAvatar,
} from "./bot-profile.mjs";
import { OrcaGroups } from "./group-chat.mjs";
import { OrcaUnread, validUnreadId } from "./unread.mjs";
import {
  listenJournal,
  mergeJournalItems,
  messageText,
} from "./journal-stream.mjs";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { OrcaError, orcaTransport } from "./transport.mjs";
import {
  attachmentRoutes,
  createAttachmentTable,
  filesForText,
  historyImageFiles,
  OrcaAttachments,
  withFileReferences,
} from "./attachments.mjs";

const SESSION_ID = /^[A-Za-z0-9_-]{8,128}$/;
const BOT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const REQUEST_ID = /^\d{13}-[a-f0-9]{32}$/;
const QUEUE_CAPABILITY = "agent-session.queued-messages.v2";
const ATTACHMENTS = "agent-session.attachments.v1";
const GROUP_ATTACHMENTS = "bots.group-attachments.v1";
const QUEUE_EDIT = "agent-session.queued-message-edit.v1";
const QUEUE_MOVE = "agent-session.queued-message-reorder.v1";
const QUEUE_IMAGE_EDIT = "agent-session.queued-message-image-edit.v1";
const queueMethods = {
  "queue-send": "agentSession.queuedMessageSend",
  "queue-remove": "agentSession.queuedMessageDelete",
  "queue-resume": "agentSession.queuedMessagesResume",
  "queue-edit": "agentSession.queuedMessageUpdate",
  "queue-move": "agentSession.queuedMessageMove",
};
const profileActions = ["bot-profile", "bot-picture", "bot-soul", "bot-models"];
const routeActions = [
  "archive",
  "send",
  "stop",
  "members",
  ...profileActions,
  "options",
  "set-option",
  "goal",
  "queue-hold",
  "read",
  ...attachmentRoutes,
  ...Object.keys(queueMethods),
];
// Settings use a stable Bot key even before it has a chat, or if Orca
// replaces its Home after a provider change. Never expose chat actions here.
const botSettingsPattern = new RegExp(
  "^/(bots)/([a-f0-9]{32})/(" + profileActions.join("|") + ")$",
);
const routePattern = new RegExp(
  "^/(direct|bot|group)/([a-f0-9]{32})(?:/(" + routeActions.join("|") + "))?$",
);
const id = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= 512;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const alias = (kind, nativeId) =>
  hash(JSON.stringify([kind, nativeId])).slice(0, 32);
const scopeError = () =>
  new OrcaError("无权访问此 Orca 资源。", 403, "orca_forbidden");
const invalid = () =>
  new OrcaError("请检查 Orca 操作的输入。", 400, "orca_invalid");
const rpcError = () =>
  new OrcaError("Orca 返回的数据异常，请刷新后重试。", 503, "orca_response");
const list = (result, key) => {
  if (!Array.isArray(result?.[key])) throw rpcError();
  return result[key];
};
const label = (value, fallback) =>
  typeof value === "string" && value.trim() ? value.slice(0, 160) : fallback;

function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  return (
    "{" +
    Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => JSON.stringify(key) + ":" + canonical(value[key]))
      .join(",") +
    "}"
  );
}

export function operation(
  method,
  sessionId,
  clientOperationId,
  expectedRuntimeFence,
  fields,
) {
  return {
    sessionId,
    clientOperationId,
    expectedRuntimeFence,
    payloadFingerprint: hash(canonical({ method, sessionId, fields })),
  };
}

export function operationResult(result) {
  if (result?.ok === true) return result;
  const uncertain = !result || result?.ok !== false;
  throw new OrcaError(
    uncertain
      ? "Orca 返回的数据异常，请刷新记录核对。"
      : "Orca 拒绝了该操作，请刷新后查看状态。",
    uncertain ? 503 : 409,
    "orca_operation",
    uncertain ? "uncertain" : "not_submitted",
  );
}

const MAX_GOAL_LENGTH = 4000;
const isCodexGoalRoom = ({ kind, provider }) =>
  (kind === "direct" || kind === "bot") && provider === "codex";
const goalStatuses = new Set([
  "active",
  "paused",
  "blocked",
  "usageLimited",
  "budgetLimited",
  "complete",
]);

export function goalRevision(page) {
  // Fetch the current goal from options when the journal announces a change.
  // The options cover the entire session, including goals outside this page.
  const row = page.items.findLast(
    ({ body, agentId }) =>
      body?.kind === "status" &&
      (body.contextClear ||
        (agentId === undefined &&
          (body.threadGoal ||
            (body.providerFrame?.provider === "codex" &&
              [
                "notification:thread/goal/updated",
                "notification:thread/goal/cleared",
              ].includes(body.providerFrame.kind))))),
  );
  return [page.epoch, row?.sequence, row?.revision].join(":");
}

export function normalizeGoalChange(change) {
  if (change?.kind === "clear") return { kind: "clear" };
  if (change?.kind === "status" && ["active", "paused"].includes(change.status))
    return { kind: "status", status: change.status };
  if (change?.kind === "set" && typeof change.objective === "string") {
    const objective = change.objective.trim();
    if (objective && objective.length <= MAX_GOAL_LENGTH)
      return { kind: "set", objective };
  }
  throw invalid();
}

export function readThreadGoal(options) {
  if (!options) throw rpcError();
  const report = options.threadGoal;
  const current = report?.current;
  const goal =
    typeof current?.objective === "string" && goalStatuses.has(current.status)
      ? { objective: current.objective, status: current.status }
      : null;
  return { supported: Boolean(report), goal };
}

function messageFiles(body, lookup, allowNative = false) {
  return (body.blocks || []).flatMap((block) => {
    if (block.type !== "image-ref") return [];
    const file = lookup?.(block.path);
    if (file) return [file];
    if (!allowNative) return [];
    const source = block.path || block.url;
    if (typeof source !== "string" || !source) return [];
    return [
      {
        id: alias("queued-attachment", source),
        name: label(block.alt || source.split(/[\\/]/).at(-1), "附件"),
        image: false,
        localOnly: true,
      },
    ];
  });
}

function directMessages(page, author, lookup, observe) {
  const queuedIds = new Map(
    (page.submissions || [])
      .filter((row) => row.clientMessageId && row.queuedMessageId)
      .map((row) => ["orca:" + row.clientMessageId, row.queuedMessageId]),
  );
  return list(page, "items").flatMap((item) => {
    const role = item.body?.role;
    if (
      !["user", "assistant"].includes(role) ||
      item.body.kind !== "message" ||
      !id(item.itemId)
    )
      return [];
    const rawText = (item.body.blocks || [])
      .filter(
        (block) => block.type === "text" && typeof block.text === "string",
      )
      .map((block) => block.text)
      .join("\n");
    const { text, files: references } = filesForText(rawText, lookup);
    const files = historyImageFiles(item.body, lookup, references);
    // Orca records Unix milliseconds on the journal row. Restored rows may lack a timestamp.
    const observedAt = item.observedAt;
    const createdAt =
      Number.isSafeInteger(observedAt) &&
      observedAt > 0 &&
      observedAt <= 8.64e15
        ? new Date(observedAt).toISOString()
        : undefined;
    if (role === "assistant" && (text || files.length)) observe?.(item.itemId, item.sequence);
    return text || files.length
      ? [
          {
            id: item.itemId,
            role,
            author: role === "assistant" ? author : "",
            text,
            ...(role === "user" &&
              (item.body.from ||
                item.body.connectorConversation ||
                item.body.triggeredBy) &&
              { recallable: false }),
            ...(createdAt && { createdAt }),
            ...(role === "user" &&
              queuedIds.has(item.itemId) && {
                operationId: queuedIds.get(item.itemId),
              }),
            ...(role === "assistant" &&
              page.working &&
              item.turnScope?.turnItemId &&
              item.turnScope.turnItemId === page.latestTurn?.itemId && {
                streaming: true,
              }),
            ...(files.length && { files }),
          },
        ]
      : [];
  });
}

function botChats(records) {
  return records.flatMap((bot) =>
    SESSION_ID.test(bot.chatSessionId || "")
      ? [
          {
            kind: "bot",
            id: alias("bot", bot.chatSessionId),
            nativeId: bot.chatSessionId,
            title: label(bot.name, "Orca Bot"),
            agent: label(bot.name, "Orca Bot"),
            provider: bot.agent,
            bot: botIdentity(bot),
            active: false,
          },
        ]
      : [],
  );
}

function queuedBodyFingerprint(sessionId, body) {
  const {
    from,
    typedBy,
    origin,
    asker,
    connectorConversation,
    leaveEligible,
    connectorDelivery,
    connectorClaim,
    carriedCards,
    carriedAskers,
    memorySource,
    triggeredBy,
    automationRun,
    ...payload
  } = body;
  return hash(
    canonical({
      method: "agentSession.send",
      sessionId,
      fields: { body: payload },
    }),
  );
}

function queuedDrafts(page, target, lookup) {
  return Array.isArray(page.queuedMessages)
    ? page.queuedMessages
        .filter(
          (row) =>
            id(row?.messageId) && row.body?.role === "user" && !row.body.from,
        )
        .flatMap((row) => {
          const parsed = filesForText(messageText(row), lookup);
          const { text } = parsed;
          const files = [
            ...parsed.files,
            ...messageFiles(row.body, lookup, true),
          ];
          const canEdit = target.queueEdit && !row.steers;
          return text || files.length
            ? [
                {
                  id: row.messageId,
                  text,
                  paused: row.paused === true || row.state === "returned",
                  steering: row.steers === true,
                  ...(files.length && { files }),
                  ...(canEdit && {
                    fingerprint: queuedBodyFingerprint(
                      page.sessionId,
                      row.body,
                    ),
                  }),
                },
              ]
            : [];
        })
    : [];
}

function listChoices(choices) {
  const known = new Map();
  for (const choice of Array.isArray(choices) ? choices : []) {
    if (id(choice?.value) && !known.has(choice.value))
      known.set(choice.value, {
        id: choice.value,
        label: label(choice.label, choice.value),
      });
  }
  return [...known.values()];
}

const grantSets = (grants) =>
  grants.map((grant) => ({
    ...grant,
    projectIds: new Set(grant.projectIds || []),
    botIds: new Set(grant.botIds || []),
    groupIds: new Set(grant.groupIds || []),
    manageBotIds: new Set(grant.manageBotIds || []),
  }));

export class OrcaChat {
  constructor({
    grants = [],
    readGrants,
    statePath = ":memory:",
    rpc = orcaTransport(),
    paired,
  } = {}) {
    this.grants = grantSets(grants);
    this.readGrants = readGrants;
    this.grantSource = grants;
    this.rpc = rpc;
    this.paired = paired;
    this.groups = paired
      ? new OrcaGroups(
          paired,
          () => this.state(),
          (id) => alias("group", id),
        )
      : undefined;
    this.statePath = statePath;
    this.attachments = new OrcaAttachments(paired, () => this.state());
    this.unread = new OrcaUnread(
      () => this.state(),
      (grant) => this.unreadTargets(grant),
      (grant, target, runtimeId) => this.unreadSample(grant, target, runtimeId),
      (runtimeId, signal, changed) =>
        this.paired?.subscribe(
          "runtime.clientEvents.subscribe",
          {},
          runtimeId,
          signal,
          (frame) => {
            if (["agentListChanged", "botsChanged", "worktreeRowsChanged"].includes(frame.type))
              changed();
          },
          () => {},
        ),
    );
  }

  access(userId, workspaceId) {
    const current = this.readGrants?.();
    if (current && current !== this.grantSource) {
      this.grantSource = current;
      this.grants = grantSets(current);
    }
    const grant = this.grants.find(
      (grant) => grant.userId === userId && grant.workspaceId === workspaceId,
    );
    if (!this.canCreateBots(grant)) return grant;
    const created = this.state()
      .prepare(
        "SELECT bot_id FROM orca_bot_creations WHERE scope = ? AND bot_id IS NOT NULL",
      )
      .all(this.scope(grant))
      .map((row) => row.bot_id);
    return {
      ...grant,
      botIds: new Set([...grant.botIds, ...created]),
      manageBotIds: new Set([...grant.manageBotIds, ...created]),
    };
  }

  canCreateBots(grant) {
    return Boolean(this.paired && grant?.createBots === true);
  }

  state() {
    if (this.db) return this.db;
    if (this.statePath !== ":memory:") {
      mkdirSync(path.dirname(this.statePath), { recursive: true, mode: 0o700 });
      const { O_WRONLY, O_CREAT, O_NOFOLLOW } = constants;
      const fd = openSync(
        this.statePath,
        O_WRONLY | O_CREAT | O_NOFOLLOW,
        0o600,
      );
      try {
        const info = fstatSync(fd, fileStatOptions);
        if (
          !isPrivateFile(this.statePath, info)
        )
          throw Error("Orca state is not private");
      } finally {
        closeSync(fd);
      }
    }
    const db = new DatabaseSync(this.statePath);
    db.exec(`CREATE TABLE IF NOT EXISTS orca_chats (
      scope TEXT NOT NULL, request_id TEXT NOT NULL, native_id TEXT NOT NULL,
      worktree_id TEXT NOT NULL, agent TEXT NOT NULL, ready INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (scope, request_id)
    );
    CREATE TABLE IF NOT EXISTS orca_groups (
      scope TEXT NOT NULL, request_id TEXT NOT NULL, payload TEXT NOT NULL, native_id TEXT,
      PRIMARY KEY (scope, request_id)
    );
    CREATE TABLE IF NOT EXISTS orca_bot_creations (
      scope TEXT NOT NULL, request_id TEXT NOT NULL, payload TEXT NOT NULL, bot_id TEXT,
      PRIMARY KEY (scope, request_id)
    );
    CREATE TABLE IF NOT EXISTS orca_direct_archives (
      scope TEXT NOT NULL, native_id TEXT NOT NULL,
      PRIMARY KEY (scope, native_id)
    )`);
    createAttachmentTable(db);
    return (this.db = db);
  }

  close() {
    this.paired?.close();
    this.db?.close();
  }

  scope(grant) {
    return JSON.stringify([grant.userId, grant.workspaceId]);
  }

  directArchived(scope, nativeId) {
    return Boolean(
      this.state()
        .prepare("SELECT 1 FROM orca_direct_archives WHERE scope=? AND native_id=?")
        .get(scope, nativeId),
    );
  }

  async worktrees(grant) {
    if (!grant.projectIds.size) return [];
    const [projectResult, worktreeResult] = await Promise.all([
      this.rpc("project.list"),
      this.rpc("worktree.list", { limit: 2000 }),
    ]);
    const nativeProjects = list(projectResult, "projects");
    const projects = new Map(
      nativeProjects
        .filter((project) => grant.projectIds.has(project.id))
        .map((project) => [project.id, label(project.displayName, "Orca")]),
    );
    // Headless Orca can omit projectId for a repository's default worktree.
    const projectByRepo = new Map();
    for (const project of nativeProjects) {
      for (const repoId of project.sourceRepoIds ?? []) {
        const previous = projectByRepo.get(repoId);
        projectByRepo.set(
          repoId,
          previous === undefined || previous === project.id ? project.id : null,
        );
      }
    }
    return list(worktreeResult, "worktrees")
      .map((tree) => ({
        ...tree,
        projectId: tree.projectId ?? projectByRepo.get(tree.repoId),
      }))
      .filter(
        (tree) =>
          projects.has(tree.projectId) &&
          tree.hostId === "local" &&
          !tree.isBare &&
          !tree.isArchived &&
          id(tree.id) &&
          id(tree.instanceId),
      )
      .map((tree) => ({
        nativeId: tree.id,
        key: alias("workspace", tree.instanceId),
        projectId: tree.projectId,
        project: projects.get(tree.projectId),
        title: label(tree.displayName, "Orca"),
        branch: label(tree.branch, ""),
      }));
  }

  async direct(grant, trees) {
    if (!trees.length) return [];
    const native = await this.rpc("agent.list", {});
    const scope = this.scope(grant);
    const archived = new Set(
      this.state()
        .prepare("SELECT native_id FROM orca_direct_archives WHERE scope=?")
        .all(scope)
        .map((row) => row.native_id),
    );
    const treeMap = new Map(trees.map((tree) => [tree.nativeId, tree]));
    const sessions = new Map();
    const add = (nativeId, worktreeId, agent, title, active) => {
      const tree = treeMap.get(worktreeId);
      if (
        !tree ||
        !SESSION_ID.test(nativeId || "") ||
        !id(agent) ||
        nativeId.startsWith("bot-")
      )
        return;
      sessions.set(nativeId, {
        id: alias("direct", nativeId),
        nativeId,
        agent,
        title: label(title, agent),
        active,
        archived: archived.has(nativeId),
        worktree: tree.key,
        project: tree.project,
      });
    };
    const indexed = new Set();
    for (const row of list(native, "agents")) {
      indexed.add(row.orcaSessionId);
      if (row.kind === "chat" && row.hostId === "local")
        add(
          row.orcaSessionId,
          row.worktreeId,
          row.agent,
          row.title,
          row.state === "running",
        );
    }
    for (const row of this.state()
      .prepare("SELECT * FROM orca_chats WHERE scope = ? AND ready = 1")
      .all(scope)) {
      const tree = trees.find((item) => item.key === row.worktree_id);
      if (tree && !indexed.has(row.native_id))
        add(row.native_id, tree.nativeId, row.agent, null, false);
    }
    return [...sessions.values()];
  }

  async availableAgents() {
    const [supported, installed] = await Promise.all([
      this.rpc("agentSession.agents", {}),
      this.rpc("preflight.installedAgents", {}),
    ]);
    const enabled = new Set(list(installed, "agents"));
    for (const agent of installed.settings?.disabledTuiAgents || [])
      enabled.delete(agent);
    return list(supported, "agents")
      .map((entry) => entry.agent)
      .filter((agent) => id(agent) && enabled.has(agent));
  }

  async unreadTargets(grant) {
    grant = this.access(grant.userId, grant.workspaceId);
    if (!grant) throw scopeError();
    const { runtimeId } = await this.rpc("status.get");
    const [direct, bots, groups] = await Promise.all([
      this.worktrees(grant).then((trees) => this.direct(grant, trees)),
      this.groups?.botRecords(grant, runtimeId) || [],
      this.groups?.list(grant, this.scope(grant), runtimeId) || [],
    ]);
    return {
      runtimeId,
      targets: [
        ...direct.map((room) => ({ ...room, kind: "direct" })),
        ...botChats(bots),
        ...groups.map((group) => ({
          kind: "group", id: alias("group", group.id), nativeId: group.id,
        })),
      ],
    };
  }

  async unreadSample(grant, target, runtimeId) {
    grant = this.access(grant.userId, grant.workspaceId);
    if (!grant) throw scopeError();
    const { kind, id, nativeId } = target;
    const entries = [];
    const observe = (id, sequence) => entries.push([id, sequence]);
    const lookup = this.attachments.lookup(
      this.scope(grant),
      kind + "/" + id,
      !!this.paired,
    );
    if (kind === "group") {
      const room = await this.groups.read(nativeId, grant, runtimeId);
      const { pages } = await this.groups.view(room, grant, runtimeId, lookup, true, [], {
        observe,
        maxOlderPages: 1,
      });
      if ([...pages.values()].some((page) => !page)) throw rpcError();
      return {
        source: "group",
        floor: room.hasEarlier ? room.messages[0]?.sequence ?? 0 : 0,
        head: room.messages.at(-1)?.sequence ?? 0,
        entries,
      };
    }
    const page = await this.journal(nativeId);
    directMessages(page, target.agent, lookup, observe);
    return {
      source: page.epoch,
      floor: page.hasOlder ? page.items[0]?.sequence ?? 0 : 0,
      head: page.items.at(-1)?.sequence ?? 0,
      entries,
    };
  }

  async catalog(grant) {
    const status = await this.rpc("status.get");
    if (
      status?.runtimeProtocolVersion !== 3 ||
      !Array.isArray(status.capabilities)
    )
      throw new OrcaError(
        "当前 Orca 版本的运行时协议尚未验证。",
        501,
        "orca_unsupported",
      );
    const trees = await this.worktrees(grant);
    const [agents, direct, botRecords, groups, botAgents] = await Promise.all([
      trees.length ? this.availableAgents() : [],
      this.direct(grant, trees),
      this.groups?.botRecords(grant, status.runtimeId) || [],
      this.groups?.list(grant, this.scope(grant), status.runtimeId) || [],
      this.canCreateBots(grant)
        ? this.botAgentChoices(status.runtimeId).catch(() => [])
        : [],
    ]);
    return {
      version: label(status.appVersion, "Orca"),
      worktrees: trees.map(({ nativeId, ...tree }) => tree),
      agents,
      nativeStreaming: !!this.paired,
      bots: botRecords.map((bot) => ({
        ...botIdentity(bot),
        ...(grant.manageBotIds.has(bot.id) && {
          settingsKey: alias("bots", bot.id),
          defaults: {
            model: bot.launch?.model || "",
            effort: bot.launch?.options?.effort || "",
          },
        }),
      })),
      ...(botAgents.length > 0 && { botAgents }),
      conversations: [
        ...direct.map(({ nativeId, ...entry }) => ({
          kind: "direct",
          ...entry,
        })),
        ...botChats(botRecords).map(
          ({ nativeId, agent, provider, ...entry }) => entry,
        ),
        ...groups.map((group) => ({
          kind: "group",
          id: alias("group", group.id),
          title: group.name,
          members: group.members.flatMap(({ botId }) => {
            const bot = botRecords.find((entry) => entry.id === botId);
            return bot ? [botIdentity(bot)] : [];
          }),
          active: false,
        })),
      ],
    };
  }

  async botDirectory(grant) {
    if (!this.groups) throw scopeError();
    const { runtimeId } = await this.rpc("status.get");
    const [records, agents] = await Promise.all([
      this.groups.botRecords(grant, runtimeId),
      this.canCreateBots(grant)
        ? this.botAgentChoices(runtimeId).catch(() => [])
        : [],
    ]);
    return {
      agents,
      bots: records.map((bot) => ({
        ...botIdentity(bot),
        key: alias("bots", bot.id),
        canManage: grant.manageBotIds.has(bot.id),
      })),
    };
  }

  async botAgentChoices(runtimeId) {
    return list(
      await this.paired.call("bots.agentChoices", undefined, runtimeId),
      "agents",
    ).filter(id);
  }

  async createBot(grant, input, assertCurrent, { openChat = true } = {}) {
    if (!this.canCreateBots(grant)) throw scopeError();
    const { requestId, agent } = input;
    const read = (value, limit) => {
      if (
        typeof value !== "string" ||
        value.length > limit ||
        /\p{Cc}/u.test(value.replace(/\r?\n/g, ""))
      )
        throw invalid();
      return value.trim();
    };
    const name = read(input.name, 64);
    const purpose = read(input.purpose, 1000);
    const does = read(input.instructions ?? "", 500);
    if (
      typeof requestId !== "string" ||
      !BOT_ID.test(requestId) ||
      !id(agent) ||
      !name ||
      /\p{Cc}/u.test(name) ||
      !purpose
    )
      throw invalid();
    const params = { name, agent, seed: { purpose, ...(does && { does }) } };
    const fingerprint = hash(JSON.stringify(params));
    const scope = this.scope(grant);
    const db = this.state();
    const receipt = db.prepare(
      "SELECT payload,bot_id FROM orca_bot_creations WHERE scope=? AND request_id=?",
    );
    const unknown = () =>
      new OrcaError(
        "Orca Bot 创建结果待核对，请在 Orca 的 Bot 列表查看。",
        409,
        "orca_bot_creation_pending",
        "uncertain",
      );
    const destination = (row) => {
      if (row.payload !== fingerprint) throw invalid();
      if (!row.bot_id) throw unknown();
      if (!openChat) return { key: alias("bots", row.bot_id) };
      return this.openBot(
        this.access(grant.userId, grant.workspaceId),
        { botId: row.bot_id },
        assertCurrent,
      );
    };
    const prior = receipt.get(scope, requestId);
    if (prior) return destination(prior);

    const { runtimeId } = await this.rpc("status.get");
    if (!(await this.botAgentChoices(runtimeId)).includes(agent))
      throw invalid();
    const native = await this.paired.call("bots.list", undefined, runtimeId);
    if (!native?.botsEnabled) throw scopeError();
    if (
      list(native, "bots").some(
        (bot) =>
          typeof bot.name === "string" &&
          bot.name.normalize("NFC").toLowerCase() ===
            name.normalize("NFC").toLowerCase(),
      )
    )
      throw new OrcaError(
        "此 Bot 名称已被使用。",
        409,
        "orca_bot_name_taken",
        "not_submitted",
      );
    assertCurrent();
    const reserved = db
      .prepare(
        "INSERT OR IGNORE INTO orca_bot_creations (scope,request_id,payload) VALUES (?,?,?)",
      )
      .run(scope, requestId, fingerprint);
    if (!reserved.changes) return destination(receipt.get(scope, requestId));
    try {
      const { bot } = await this.paired.call("bots.create", params, runtimeId, {
        mutation: true,
        timeout: 25000,
      });
      if (!BOT_ID.test(bot?.id || "")) throw unknown();
      db.prepare(
        "UPDATE orca_bot_creations SET bot_id=? WHERE scope=? AND request_id=?",
      ).run(bot.id, scope, requestId);
      if (openChat && SESSION_ID.test(bot.chatSessionId || ""))
        return { kind: "bot", id: alias("bot", bot.chatSessionId) };
      return destination(receipt.get(scope, requestId));
    } catch (error) {
      if (
        error instanceof OrcaError &&
        error.outcome === "not_submitted" &&
        !receipt.get(scope, requestId)?.bot_id
      ) {
        db.prepare(
          "DELETE FROM orca_bot_creations WHERE scope=? AND request_id=?",
        ).run(scope, requestId);
        throw error;
      }
      throw unknown();
    }
  }

  async createDirect(grant, input, assertCurrent = () => {}) {
    if (
      !REQUEST_ID.test(input.requestId || "") ||
      !id(input.worktree) ||
      !id(input.agent)
    )
      throw invalid();
    const tree = (await this.worktrees(grant)).find(
      (item) => item.key === input.worktree,
    );
    if (!tree) throw scopeError();
    const scope = this.scope(grant);
    const sessionId = alias(
      "session",
      JSON.stringify([scope, input.requestId]),
    );
    const db = this.state();
    db.prepare(
      `INSERT OR IGNORE INTO orca_chats
      (scope, request_id, native_id, worktree_id, agent) VALUES (?, ?, ?, ?, ?)`,
    ).run(scope, input.requestId, sessionId, tree.key, input.agent);
    const existing = db
      .prepare("SELECT * FROM orca_chats WHERE scope = ? AND request_id = ?")
      .get(scope, input.requestId);
    if (existing.worktree_id !== tree.key || existing.agent !== input.agent)
      throw invalid();
    if (!existing.ready) {
      if (!(await this.availableAgents()).includes(input.agent))
        throw invalid();
      const fields = { worktree: "id:" + tree.nativeId, agent: input.agent };
      const envelope = operation(
        "agentSession.create",
        sessionId,
        input.requestId,
        null,
        fields,
      );
      assertCurrent();
      const response = operationResult(
        await this.rpc(
          "agentSession.create",
          { envelope, ...fields },
          { mutation: true, timeout: 25000 },
        ),
      );
      if (response.value?.sessionId !== sessionId)
        throw new OrcaError(
          "Orca 会话创建结果不明，请用原请求重试。",
          503,
          "orca_response",
          "uncertain",
        );
      db.prepare(
        "UPDATE orca_chats SET ready = 1 WHERE scope = ? AND request_id = ?",
      ).run(scope, input.requestId);
    }
    return { id: alias("direct", sessionId), kind: "direct" };
  }

  async handle(
    grant,
    endpoint,
    method,
    input,
    cursor,
    assertCurrent = () => {},
    mixedSession,
  ) {
    if (endpoint === "/bots" && method === "GET")
      return this.botDirectory(grant);
    if (endpoint === "/bots" && method === "POST")
      return this.createBot(grant, input, assertCurrent, { openChat: false });
    if (endpoint === "/catalog" && method === "GET") return this.catalog(grant);
    if (endpoint === "/unread" && method === "GET")
      return (await this.unread.scan(grant)).rooms;
    if (endpoint === "/direct" && method === "POST")
      return this.createDirect(grant, input, assertCurrent);
    if (endpoint === "/bot-create" && method === "POST")
      return this.createBot(grant, input, assertCurrent);
    if (endpoint === "/bot" && method === "POST" && this.groups)
      return this.openBot(grant, input, assertCurrent);
    if (endpoint === "/group" && method === "POST" && this.groups) {
      const runtimeId = (await this.rpc("status.get")).runtimeId;
      return this.groups.create(
        grant,
        this.scope(grant),
        runtimeId,
        input,
        assertCurrent,
      );
    }
    if (endpoint === "/bot-avatar" && method === "POST" && this.groups) {
      if (!grant.botIds.has(input.botId)) throw scopeError();
      const { runtimeId } = await this.rpc("status.get");
      const bot = (await this.groups.botRecords(grant, runtimeId)).find(
        (entry) => entry.id === input.botId,
      );
      if (!bot) throw scopeError();
      return readBotAvatar(this.paired, bot, runtimeId);
    }
    const route = routePattern.exec(endpoint) || botSettingsPattern.exec(endpoint);
    if (!route) throw new OrcaError("Orca 操作不存在。", 404, "orca_not_found");
    const [, kind, key, action] = route;
    if (action === "read" && method === "POST") {
      if (
        !Array.isArray(input.ids) ||
        input.ids.length === 0 ||
        input.ids.length > 200 ||
        !input.ids.every(validUnreadId)
      ) throw invalid();
      const target = await this.target(grant, kind, key);
      assertCurrent();
      return this.unread.read(target.scope, target.room, input.ids);
    }
    const profile = profileActions.includes(action);
    if (
      ["bot-profile", "goal"].includes(action)
        ? !["GET", "POST"].includes(method)
        : method !== (action && action !== "options" ? "POST" : "GET")
    )
      throw new OrcaError("不支持此操作。", 405, "orca_method");
    if (
      (profile && kind !== "bot" && kind !== "bots") ||
      (action === "archive" && kind !== "direct") ||
      (action === "goal" && kind === "group") ||
      (action === "members" && kind !== "group") ||
      (kind === "group" &&
        (Object.hasOwn(queueMethods, action) ||
          ["queue-hold", "options", "set-option"].includes(action)))
    )
      throw new OrcaError("Orca 操作不存在。", 404, "orca_not_found");
    const target = await this.target(grant, kind, key);
    if (action === "archive") {
      if (typeof input.archived !== "boolean") throw invalid();
      assertCurrent();
      const statement = input.archived
        ? "INSERT OR IGNORE INTO orca_direct_archives (scope,native_id) VALUES (?,?)"
        : "DELETE FROM orca_direct_archives WHERE scope=? AND native_id=?";
      this.state().prepare(statement).run(target.scope, target.nativeId);
      return { archived: input.archived };
    }
    const writesDirect =
      kind === "direct" &&
      action &&
      method === "POST" &&
      !["attach-preview", "attach-abort"].includes(action) &&
      !(action === "queue-hold" && input.action === "release");
    const assertWritable = () => {
      assertCurrent();
      if (writesDirect && this.directArchived(target.scope, target.nativeId))
        throw new OrcaError(
          "此会话已归档，请先取消归档。",
          409,
          "orca_archived",
        );
    };
    if (writesDirect) assertWritable();
    if (action === "goal") {
      if (method === "GET") return this.threadGoal(target);
      return this.changeThreadGoal(target, input, async () => {
        // Orca replaces a Bot's Home when its agent changes.
        if (
          kind === "bot" &&
          !isCodexGoalRoom(await this.target(grant, kind, key))
        )
          throw scopeError();
        assertWritable();
      });
    }
    if (
      kind === "bots" &&
      input.groupContext !== undefined &&
      (action === "bot-models" || (action === "bot-profile" && method === "POST"))
    ) {
      const session = await this.groupModelSession(
        grant, target, input.groupContext, mixedSession,
      );
      if (session && action === "bot-models" && input.agent === session.provider)
        return this.sessionOptions(session);
      if (session && action === "bot-profile" && (input.model || input.effort))
        return this.saveGroupModel(target, session, input, assertCurrent);
    }
    if (action === "bot-models") {
      if (!target.canManageBot) throw scopeError();
      if (target.nativeId && input.agent === target.provider)
        return this.sessionOptions(target);
      const { agents } = await this.paired.call(
        "bots.agentChoices",
        undefined,
        target.runtimeId,
      );
      if (!Array.isArray(agents) || !agents.includes(input.agent))
        throw invalid();
      const catalog = await this.rpc("agentSession.modelCatalog", {
        agent: input.agent,
        waitForListing: true,
      });
      return {
        models: (Array.isArray(catalog?.models) ? catalog.models : [])
          .filter((item) => id(item?.id))
          .map((model) => ({
            id: model.id,
            label: label(model.label, model.id),
            efforts: listChoices([
              ...(model.efforts || []),
              ...(model.chatEfforts || []),
            ]),
          })),
      };
    }
    if (profile)
      return handleBotProfile(
        this.paired,
        target,
        method,
        action,
        input,
        assertCurrent,
      );
    if (attachmentRoutes.includes(action))
      return this.attachments.handle(
        target.scope,
        target.room,
        {
          ...target,
          supported: target.canAttach,
          nativeId: target.nativeId || target.group?.members[0]?.sessionId,
        },
        action,
        input,
        assertWritable,
      );
    if (kind !== "group") {
      if (action === "options") return this.sessionOptions(target);
      return this.directRoom(target, action, input, cursor, assertWritable);
    }
    const room = await this.groups.read(
      target.group.id,
      grant,
      target.runtimeId,
      action ? undefined : cursor,
    );
    if (action) {
      const files =
        action === "send"
          ? this.attachmentPaths(target, input.attachmentIds)
          : [];
      return this.groups.mutate(
        room.group,
        grant,
        target.runtimeId,
        action,
        files.length && typeof input.text === "string"
          ? { ...input, text: withFileReferences(input.text, files) }
          : input,
        assertCurrent,
        files.filter((file) => file.image).map((file) => file.path),
      );
    }
    return (
      await this.groups.view(
        room,
        grant,
        target.runtimeId,
        this.attachmentLookup(target),
        target.canAttach,
      )
    ).snapshot;
  }

  async openBot(grant, input, assertCurrent) {
    if (!id(input.botId) || !grant.botIds.has(input.botId)) throw scopeError();
    const { runtimeId } = await this.rpc("status.get");
    const records = await this.groups.botRecords(grant, runtimeId);
    const bot = records.find((entry) => entry.id === input.botId);
    if (!bot) throw scopeError();
    assertCurrent();
    const result = await this.paired.call(
      "bots.chat.open",
      { botId: bot.id },
      runtimeId,
      { mutation: true, timeout: 25000 },
    );
    if (!SESSION_ID.test(result?.sessionId || "")) throw rpcError();
    return { kind: "bot", id: alias("bot", result.sessionId) };
  }

  async target(grant, kind, key) {
    const { runtimeId, capabilities } = await this.rpc("status.get");
    const has = (value) =>
      Array.isArray(capabilities) && capabilities.includes(value);
    const common = {
      runtimeId,
      scope: this.scope(grant),
      room: kind + "/" + key,
      queueSupported: has(QUEUE_CAPABILITY),
      queueEdit: has(QUEUE_EDIT),
      queueMove: has(QUEUE_MOVE),
      queueImageEdit: Boolean(this.paired && has(QUEUE_IMAGE_EDIT)),
      canAttach: Boolean(
        this.paired &&
        has(ATTACHMENTS) &&
        (kind !== "group" || has(GROUP_ATTACHMENTS)),
      ),
    };
    if (kind === "direct") {
      const direct = (
        await this.direct(grant, await this.worktrees(grant))
      ).find((row) => row.id === key);
      if (!direct) throw scopeError();
      return { ...direct, ...common, kind, provider: direct.agent };
    }
    if (!this.groups) throw scopeError();
    if (kind === "bots") {
      const records = await this.groups.botRecords(grant, runtimeId);
      const bot = records.find((item) => alias("bots", item.id) === key);
      if (!bot || !grant.manageBotIds.has(bot.id)) throw scopeError();
      return {
        runtimeId,
        botRecord: bot,
        canManageBot: true,
        soulWrite: has("files.write.identical-noop.v1"),
      };
    }
    if (kind === "bot") {
      const records = await this.groups.botRecords(grant, runtimeId);
      const bot = botChats(records).find((row) => row.id === key);
      if (!bot) throw scopeError();
      return {
        ...bot,
        ...common,
        botRecord: records.find((entry) => entry.id === bot.bot.id),
        canManageBot: grant.manageBotIds.has(bot.bot.id),
        soulWrite: has("files.write.identical-noop.v1"),
      };
    }
    const group = (
      await this.groups.list(grant, this.scope(grant), runtimeId)
    ).find((row) => alias("group", row.id) === key);
    if (!group) throw scopeError();
    return {
      group,
      ...common,
      canAttach: common.canAttach && Boolean(group.members[0]?.sessionId),
    };
  }

  attachmentLookup(target) {
    return this.attachments.lookup(target.scope, target.room, target.canAttach);
  }

  attachmentPaths(target, ids) {
    if (ids === undefined || (Array.isArray(ids) && !ids.length)) return [];
    if (!target.canAttach) throw invalid();
    return this.attachments.resolve(target.scope, target.room, ids);
  }

  async threadGoal(target) {
    if (!isCodexGoalRoom(target))
      return { supported: false, goal: null };
    const options = await this.rpc("agentSession.options", {
      sessionId: target.nativeId,
    });
    return readThreadGoal(options);
  }

  async changeThreadGoal(target, input, assertCurrent) {
    if (!REQUEST_ID.test(input.requestId || "")) throw invalid();
    const fields = { change: normalizeGoalChange(input.change) };
    const { supported } = await this.threadGoal(target);
    if (!supported)
      throw new OrcaError(
        "当前 Orca 会话未开启目标模式。",
        409,
        "orca_goal_unsupported",
      );
    const method = "agentSession.threadGoal";
    const page = await this.journal(target.nativeId);
    const envelope = operation(
      method,
      target.nativeId,
      input.requestId,
      page.fence,
      fields,
    );
    await assertCurrent();
    const result = operationResult(
      await this.rpc(
        method,
        { envelope, ...fields },
        { mutation: true, timeout: 25000 },
      ),
    );
    if (result.value?.change !== fields.change.kind)
      throw new OrcaError(
        "目标操作结果待确认，请同步状态后重试。",
        503,
        "orca_goal_uncertain",
        "uncertain",
      );
    return { accepted: true };
  }

  async groupModelSession(grant, target, context, mixedSession) {
    const bot = target.botRecord;
    const { kind, id } = context ?? {};
    if (typeof id !== "string") throw invalid();
    let nativeId;
    if (kind === "orca" && /^[a-f0-9]{32}$/.test(id)) {
      const room = await this.target(grant, "group", id);
      if (room.runtimeId !== target.runtimeId) throw scopeError();
      nativeId = room.group.members.find((m) => m.botId === bot.id)?.sessionId;
    } else if (kind === "mixed" && BOT_ID.test(id) && mixedSession) {
      nativeId = await mixedSession(id, { ...bot, runtimeId: target.runtimeId });
      if (nativeId === null) return null;
    } else throw invalid();
    if (
      !/^bot-group-member-[a-z0-9-]+$/i.test(nativeId) ||
      nativeId === bot.chatSessionId
    ) throw scopeError();
    return { nativeId, provider: bot.agent, runtimeId: target.runtimeId };
  }

  async saveGroupModel(target, session, input, assertCurrent) {
    const { model, effort } = input;
    if (input.agent !== undefined && input.agent !== session.provider)
      throw invalid();
    const current = await this.sessionOptions(session);
    const choice = current.models.find((m) => m.id === (model || current.model));
    if (!choice || (effort && !choice.efforts.some((e) => e.id === effort)))
      throw invalid();
    const result = await handleBotProfile(
      this.paired, target, "POST", "bot-profile", input, assertCurrent,
    );
    // Bot launch options seed new sessions only. Existing members keep their
    // session, history and fence. Changing model can reset effort, so re-read it.
    try {
      let options = current;
      for (const key of ["model", "effort"]) {
        const value = input[key];
        if (!value || options[key] === value) continue;
        const requestId = Date.now() + "-" + randomUUID().replaceAll("-", "");
        await this.directRoom(
          session, "set-option", { key, value, requestId }, undefined, assertCurrent,
        );
        options = await this.sessionOptions(session);
        if (options[key] !== value) throw rpcError();
      }
      if (options === current) options = await this.sessionOptions(session);
      if ((model && options.model !== model) || (effort && options.effort !== effort))
        throw rpcError();
      return {
        ...result,
        applied: { model: options.model, effort: options.effort },
      };
    } catch (error) {
      assertCurrent();
      if (error.code === "orca_session_changed") throw error;
      throw new OrcaError(
        "Bot 默认配置已保存，本群会话尚未确认切换，请刷新后重试。",
        409, "orca_group_model_unconfirmed", "uncertain",
      );
    }
  }

  async sessionOptions(target) {
    const args = { sessionId: target.nativeId };
    const options = await this.rpc("agentSession.options", args);
    const current = options.current || {};
    let catalog;
    if (
      id(target.provider) &&
      (options.modelsKnown === false || !options.models?.length)
    )
      catalog = await this.rpc(
        "agentSession.modelCatalog",
        { ...args, agent: target.provider },
        { timeout: 6000 },
      ).catch(() => null);
    const models = new Map();
    for (const model of [
      ...(Array.isArray(options.models) ? options.models : []),
      ...(Array.isArray(catalog?.models) ? catalog.models : []),
    ]) {
      if (!id(model?.id)) continue;
      const combined = listChoices([
        ...(model.efforts || []),
        ...(model.chatEfforts || []),
      ]);
      const old = models.get(model.id);
      models.set(model.id, {
        id: model.id,
        label: label(model.label, model.id),
        efforts: combined.length ? combined : old?.efforts || [],
      });
    }
    return {
      models: [...models.values()],
      model: id(current.model) ? current.model : "",
      effort: id(current.effort) ? current.effort : "",
      acceptsImages: options.acceptsImages !== false,
    };
  }

  async listen(grant, kind, key, signal, emit, reject) {
    if (!this.paired)
      throw new OrcaError(
        "此实例尚未配置 Orca 配对通道。",
        501,
        "orca_pairing_disabled",
      );
    const target = await this.target(grant, kind, key);
    if (kind === "group")
      return this.groups.listen(
        target.group,
        grant,
        target.runtimeId,
        signal,
        emit,
        reject,
        this.attachmentLookup(target),
        target.canAttach,
      );
    const restored = await this.journal(target.nativeId);
    if (signal.aborted) return;
    emit(this.directSnapshot(target, restored));
    let archive;
    listenJournal(
      this.paired,
      target.runtimeId,
      target.nativeId,
      signal,
      (page) => {
        if (!archive || archive.epoch !== page.epoch) {
          archive = {
            epoch: page.epoch,
            items:
              restored.epoch === page.epoch
                ? page.items.length
                  ? restored.items.filter(
                      (item) => item.sequence < page.items[0].sequence,
                    )
                  : restored.items
                : [],
          };
        }
        const merged = mergeJournalItems(archive.items, page.items, 640);
        const retainedArchive =
          archive.items.length > 0 &&
          merged.items.length > 0 &&
          merged.items[0].sequence <= archive.items[0].sequence;
        const hasOlder =
          merged.trimmed ||
          (retainedArchive ? restored.hasOlder : page.hasOlder);
        const nextCursor = merged.trimmed
          ? { epoch: page.epoch, sequence: merged.items[0].sequence }
          : retainedArchive && restored.hasOlder && restored.window?.nextCursor
            ? restored.window.nextCursor
            : page.window?.nextCursor;
        emit(
          this.directSnapshot(target, {
            ...page,
            items: merged.items,
            hasOlder,
            window: nextCursor ? { ...page.window, nextCursor } : page.window,
          }),
        );
      },
      reject,
    );
  }

  async journal(sessionId, before) {
    let cursor;
    if (before) {
      const match = /^([A-Za-z0-9_-]{1,128}):([0-9]{1,15})$/.exec(before);
      if (!match) throw invalid();
      cursor = { epoch: match[1], sequence: Number(match[2]) };
    }
    const result = operationResult(
      await this.rpc("agentSession.history", {
        sessionId,
        direction: cursor ? "before" : "tail",
        limit: 100,
        ...(cursor && { cursor }),
      }),
    );
    if (
      result.page?.sessionId !== sessionId ||
      !Number.isSafeInteger(result.page.fence) ||
      result.page.fence < 1
    )
      throw rpcError();
    return result.page;
  }

  directSnapshot(session, page) {
    const lookup = this.attachmentLookup(session);
    const messages = directMessages(page, session.agent, lookup);
    const needsAttention = (page.actionablePromptIds || []).length > 0;
    const turn = page.latestTurn?.turn;
    const stopToken =
      turn?.state === "running" ? alias("turn", turn.turnId) : undefined;
    return {
      title: session.title,
      ...(session.kind === "direct" && {
        archived: this.directArchived(session.scope, session.nativeId),
      }),
      ...(isCodexGoalRoom(session) && {
        goalRevision: goalRevision(page),
      }),
      ...(session.bot && {
        bot: session.bot,
        canManageBot: session.canManageBot,
      }),
      messages,
      ...(page.working === true &&
        stopToken &&
        !needsAttention &&
        !messages.some((message) => message.streaming) && {
          thinking: [{ id: stopToken, author: session.agent }],
        }),
      working: page.working === true,
      canAttach: session.canAttach,
      ...(session.queueSupported && {
        queueSupported: true,
        queued: queuedDrafts(page, session, lookup),
        queuePaused: Boolean(page.queuePause),
        queueEdit: session.queueEdit,
        queueMove: session.queueMove,
        queueImageEdit: session.queueImageEdit,
      }),
      needsAttention,
      stopToken,
      before:
        page.hasOlder && page.window?.nextCursor
          ? page.window.nextCursor.epoch + ":" + page.window.nextCursor.sequence
          : undefined,
    };
  }

  async directRoom(session, action, input, before, assertCurrent) {
    const sessionId = session.nativeId;
    const page = await this.journal(sessionId, action ? undefined : before);
    if (!action) return this.directSnapshot(session, page);
    if (action === "queue-hold")
      return this.queueHold(session, page, input, assertCurrent);
    if (!REQUEST_ID.test(input.requestId || "")) throw invalid();
    let fields;
    let method;
    let usesAttachments = false;
    if (action === "send") {
      const files = this.attachmentPaths(session, input.attachmentIds);
      if (
        typeof input.text !== "string" ||
        (!input.text.trim() && !files.length) ||
        Buffer.byteLength(input.text) > 32000 ||
        (input.delivery !== undefined &&
          !["queue", "steer"].includes(input.delivery))
      )
        throw invalid();
      method = "agentSession.send";
      usesAttachments = !!files.length;
      const text = withFileReferences(input.text, files);
      fields = {
        body: {
          kind: "message",
          role: "user",
          blocks: [
            ...(text.trim() ? [{ type: "text", text }] : []),
            ...files
              .filter((file) => file.image)
              .map(({ path }) => ({ type: "image-ref", path })),
          ],
        },
        ...(session.queueSupported &&
          input.delivery === "queue" && {
            delivery: "queue-if-active",
          }),
      };
    } else if (action === "set-option") {
      const { key, value } = input;
      const options = await this.sessionOptions(session);
      const choices =
        key === "model"
          ? options.models
          : key === "effort"
            ? options.models.find((model) => model.id === options.model)
                ?.efforts || []
            : [];
      if (
        typeof value !== "string" ||
        !choices.some((choice) => choice.id === value)
      )
        throw invalid();
      method = "agentSession.setOption";
      fields = { key, value };
    } else if (Object.hasOwn(queueMethods, action)) {
      if (!session.queueSupported)
        throw new OrcaError(
          "此 Orca 运行时不支持排队操作。",
          409,
          "orca_queue_unsupported",
        );
      const queue = queuedDrafts(page, session, this.attachmentLookup(session));
      if (action === "queue-resume") {
        if (!page.queuePause || !queue.length) return { accepted: false };
        fields = {};
      } else {
        const item = queue.find((entry) => entry.id === input.messageId);
        if (!item || item.steering) return { accepted: false };
        fields = { messageId: item.id };
        if (action === "queue-move") {
          if (
            !session.queueMove ||
            input.beforeMessageId === item.id ||
            (input.beforeMessageId !== null &&
              !queue.some(
                (entry) =>
                  entry.id === input.beforeMessageId && !entry.steering,
              ))
          )
            throw invalid();
          fields.beforeMessageId = input.beforeMessageId;
        } else if (action === "queue-edit") {
          if (
            !session.queueEdit ||
            typeof input.text !== "string" ||
            Buffer.byteLength(input.text) > 32000 ||
            (!input.text.trim() &&
              !item.files?.length &&
              !input.attachmentIds?.length) ||
            typeof input.fingerprint !== "string" ||
            !/^[a-f0-9]{64}$/.test(input.fingerprint)
          )
            throw invalid();
          fields.expectedBodyFingerprint = input.fingerprint;
          fields.text = input.text;
          usesAttachments = session.queueImageEdit;
          const original = page.queuedMessages.find(
            (entry) => entry.messageId === item.id,
          );
          const lookup = this.attachmentLookup(session);
          const documentIds = filesForText(
            messageText(original),
            lookup,
          ).files.map((file) => file.id);
          const documents = [];
          if (input.attachmentIds !== undefined) {
            if (
              !session.queueImageEdit ||
              !Array.isArray(input.attachmentIds) ||
              input.attachmentIds.length > 20 ||
              new Set(input.attachmentIds).size !== input.attachmentIds.length
            )
              throw invalid();
            const blocks = new Map();
            for (const block of original.body.blocks || []) {
              if (block.type !== "image-ref") continue;
              const file = messageFiles({ blocks: [block] }, lookup, true)[0];
              if (file) blocks.set(file.id, block);
            }
            fields.images = [];
            for (const id of input.attachmentIds) {
              const existing = blocks.get(id);
              if (existing) fields.images.push(existing);
              else {
                const [file] = this.attachmentPaths(session, [id]);
                if (file.image)
                  fields.images.push({ type: "image-ref", path: file.path });
                else documents.push(file);
              }
            }
            if (
              !fields.images.length &&
              !documents.length &&
              !input.text.trim()
            )
              throw invalid();
          } else if (documentIds.length) {
            documents.push(...this.attachmentPaths(session, documentIds));
          }
          fields.text = withFileReferences(fields.text, documents);
        }
      }
      method = queueMethods[action];
    } else {
      const turn = page.latestTurn?.turn;
      if (
        turn?.state !== "running" ||
        !id(turn.turnId) ||
        input.stopToken !== alias("turn", turn.turnId)
      )
        return { accepted: false };
      method = "agentSession.cancel";
      fields = { turnId: turn.turnId };
    }
    const envelope = operation(
      method,
      sessionId,
      input.requestId,
      page.fence,
      fields,
    );
    const payload = { envelope, ...fields };
    const opts = { mutation: true, timeout: 25000 };
    assertCurrent();
    const result = operationResult(
      usesAttachments
        ? await this.paired.call(method, payload, session.runtimeId, opts)
        : await this.rpc(method, payload, opts),
    );
    if (
      action === "queue-edit" &&
      !["updated", "unchanged"].includes(result.value?.status)
    )
      throw new OrcaError(
        "排队消息已更改或开始执行。",
        409,
        "orca_queue_changed",
      );
    if (
      action === "queue-move" &&
      !["moved", "unchanged"].includes(result.value?.status)
    )
      throw new OrcaError(
        "队列顺序已改变，请重试。",
        409,
        "orca_queue_changed",
      );
    return { accepted: true };
  }

  async queueHold(session, page, input, assertCurrent) {
    const { action, messageId, editId, fingerprint } = input;
    if (
      !session.queueEdit ||
      !id(messageId) ||
      !id(editId) ||
      !["acquire", "renew", "release"].includes(action) ||
      (action === "acquire" &&
        (typeof fingerprint !== "string" ||
          !/^[a-f0-9]{64}$/.test(fingerprint)))
    )
      throw invalid();
    if (action !== "release") {
      const card = queuedDrafts(
        page,
        session,
        this.attachmentLookup(session),
      ).find((entry) => entry.id === messageId);
      if (!card || card.steering) return { status: "gone" };
    }
    assertCurrent();
    const params = {
      sessionId: session.nativeId,
      messageId,
      editId,
      action,
      ...(action === "acquire" && { expectedBodyFingerprint: fingerprint }),
    };
    const opts = { mutation: true, timeout: 10000 };
    const method = "agentSession.queuedMessageEditHold";
    const result = session.queueImageEdit
      ? await this.paired.call(method, params, session.runtimeId, opts)
      : await this.rpc(method, params, opts);
    return result?.value || result;
  }
}
