export type OrcaTarget = { id: string; kind: "direct" | "bot" | "group" };
export type OrcaBot = {
  id: string;
  name: string;
  agent?: string;
  settingsKey?: string;
  defaults?: { model: string; effort: string };
  avatar?: string | null;
  paused?: boolean;
  working?: boolean;
};
export type OrcaReplyMode =
  { kind: "all" | "mentions" } | { kind: "bot"; botId: string };
export type OrcaGroupDraft = {
  name: string;
  botIds: string[];
  revision: number;
  replyMode: OrcaReplyMode;
};
export type OrcaConversation = OrcaTarget & {
  title: string;
  project?: string;
  bot?: OrcaBot;
  members?: OrcaBot[];
  active: boolean;
  archived?: boolean;
};
export type OrcaWorktree = {
  key: string;
  project: string;
  title: string;
  branch: string;
};
export type OrcaCatalog = {
  version: string;
  worktrees: OrcaWorktree[];
  agents: string[];
  conversations: OrcaConversation[];
  bots: OrcaBot[];
  groupCreation?: boolean;
  botAgents?: string[];
};
export type OrcaFile = {
  id: string;
  name: string;
  image: boolean;
  localOnly?: boolean;
};
export type OrcaModelChoice = { id: string; label: string };
export type OrcaOptions = {
  models: (OrcaModelChoice & { efforts: OrcaModelChoice[] })[];
  model: string;
  effort: string;
  acceptsImages: boolean;
};
export type OrcaGoal = {
  objective: string;
  status:
    | "active"
    | "paused"
    | "blocked"
    | "usageLimited"
    | "budgetLimited"
    | "complete";
};
export type OrcaGoalState = { supported: boolean; goal: OrcaGoal | null };
export type OrcaGoalChange =
  | { kind: "set"; objective: string }
  | { kind: "status"; status: "active" | "paused" }
  | { kind: "clear" };

export const MAX_ORCA_GOAL_LENGTH = 4000;

export function orcaGoalCommand(
  text: string,
): OrcaGoalChange | { kind: "compose" } | { kind: "edit" } | undefined {
  const match = /^\/goal(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return;
  const objective = match[1] || "";
  switch (objective.toLowerCase()) {
    case "":
      return { kind: "compose" };
    case "edit":
      return { kind: "edit" };
    case "pause":
      return { kind: "status", status: "paused" };
    case "resume":
      return { kind: "status", status: "active" };
    case "clear":
      return { kind: "clear" };
    default:
      return { kind: "set", objective };
  }
}

export type OrcaQueuedDraft = {
  id: string;
  text: string;
  paused: boolean;
  steering: boolean;
  fingerprint?: string;
  files?: OrcaFile[];
};
export type OrcaRoomMessage = {
  id: string;
  role: "user" | "assistant";
  author: string;
  text: string;
  createdAt?: string;
  files?: OrcaFile[];
  operationId?: string;
  botId?: string;
  streaming?: boolean;
  recallable?: false;
};
export type OrcaRoomSnapshot = {
  title: string;
  archived?: boolean;
  goalRevision?: string;
  messages: OrcaRoomMessage[];
  working: boolean;
  needsAttention: boolean;
  thinking?: { id: string; author: string; botId?: string }[];
  before?: string;
  stopToken?: string;
  members?: OrcaBot[];
  bot?: OrcaBot;
  canManageBot?: boolean;
  replyMode?: OrcaReplyMode;
  revision?: number;
  queueSupported?: boolean;
  queuePaused?: boolean;
  queued?: OrcaQueuedDraft[];
  queueEdit?: boolean;
  queueImageEdit?: boolean;
  queueMove?: boolean;
  canAttach?: boolean;
  partial?: boolean;
};
export type OrcaQuote = {
  botId: string;
  speaker: string;
  text: string;
  recipientId?: string;
};
export type OrcaDraft = {
  text: string;
  quote?: OrcaQuote;
  goalMode?: boolean;
  requestId?: string;
  messageId?: string;
  revision?: number;
  delivery?: "queue" | "steer";
  files?: OrcaFile[];
};

export const orcaRoute = (target: OrcaTarget) => target.kind + "/" + target.id;
export const orcaPath = (target: OrcaTarget) =>
  "/chat/orca/" + orcaRoute(target);

export function orcaTarget(path: string): OrcaTarget | undefined {
  const clean = path.split("?")[0];
  const match = /^\/chat\/orca\/(direct|bot|group)\/([a-f0-9]{32})$/.exec(
    clean,
  );
  if (match) return { kind: match[1] as OrcaTarget["kind"], id: match[2] };
}

export function isOrcaRoomSnapshot(value: unknown): value is OrcaRoomSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.title !== "string" || !Array.isArray(candidate.messages))
    return false;
  if (
    candidate.thinking !== undefined &&
    (!Array.isArray(candidate.thinking) ||
      !candidate.thinking.every(
        (entry) =>
          entry &&
          typeof entry.id === "string" &&
          typeof entry.author === "string",
      ))
  )
    return false;
  return candidate.messages.every((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      return false;
    const row = entry as Record<string, unknown>;
    return (
      typeof row.id === "string" &&
      row.id.length > 0 &&
      (row.role === "user" || row.role === "assistant") &&
      typeof row.author === "string" &&
      typeof row.text === "string"
    );
  });
}

export function shouldAcceptOrcaSnapshot(
  current: OrcaRoomSnapshot | undefined,
  incoming: OrcaRoomSnapshot,
  source: "sse" | "get",
): boolean {
  if (!isOrcaRoomSnapshot(incoming)) return false;
  if (!current) return true;
  // Never clear already-read history with an unexpectedly empty frame.
  if (current.messages.length > 0 && incoming.messages.length === 0)
    return false;
  if (
    source === "get" &&
    typeof current.revision === "number" &&
    typeof incoming.revision === "number" &&
    incoming.revision < current.revision
  )
    return false;
  return true;
}

export function mergeOrcaMessages(
  older: OrcaRoomMessage[] | undefined,
  current: OrcaRoomMessage[] | undefined,
): OrcaRoomMessage[] {
  const byId = new Map<string, OrcaRoomMessage>();
  for (const message of older || []) byId.set(message.id, message);
  for (const message of current || []) byId.set(message.id, message);
  return [...byId.values()];
}

export function mergePartialOrcaGroup(
  older: OrcaRoomMessage[],
  incoming: OrcaRoomMessage[],
) {
  // A group can first return a saved reply, then resolve the same post from its native journal.
  const replyKey = (row: OrcaRoomMessage) =>
    row.role === "assistant"
      ? JSON.stringify([
          row.id.split(":")[0],
          row.botId || row.author,
          row.text,
        ])
      : undefined;
  const current = new Map(
    incoming.flatMap((row) => {
      const key = replyKey(row);
      return key && row.text ? [[key, row] as const] : [];
    }),
  );
  return mergeOrcaMessages(
    older.map((row) => current.get(replyKey(row) || "") ?? row),
    incoming,
  );
}

const patchableRoomFields = [
  "title",
  "goalRevision",
  "working",
  "needsAttention",
  "thinking",
  "before",
  "stopToken",
  "members",
  "revision",
  "queueSupported",
  "queuePaused",
  "queued",
  "queueEdit",
  "queueImageEdit",
  "queueMove",
  "canAttach",
  "bot",
  "canManageBot",
  "replyMode",
  "partial",
] as const;

export function applyOrcaRoomFrame(
  current: OrcaRoomSnapshot | undefined,
  value: unknown,
) {
  if (isOrcaRoomSnapshot(value)) return value;
  if (!current || !value || typeof value !== "object") return;
  const patch = value as {
    type?: string;
    fields?: Record<string, unknown>;
    changes?: unknown[];
    order?: unknown[];
  };
  if (
    patch.type !== "orca-delta" ||
    !Array.isArray(patch.changes) ||
    !patch.fields
  )
    return;
  const rows = new Map(current.messages.map((row) => [row.id, row]));
  for (const value of patch.changes) {
    if (!value || typeof value !== "object") return;
    const change = value as {
      row?: OrcaRoomMessage;
      id?: string;
      from?: number;
      append?: string;
    };
    if (change.row && typeof change.row.id === "string")
      rows.set(change.row.id, change.row);
    else {
      const old = rows.get(change.id || "");
      if (
        !old ||
        old.text.length !== change.from ||
        typeof change.append !== "string"
      )
        return;
      rows.set(old.id, { ...old, text: old.text + change.append });
    }
  }
  const order = patch.order ?? current.messages.map((row) => row.id);
  if (!Array.isArray(order) || new Set(order).size !== order.length) return;
  const next: Record<string, unknown> = {
    ...current,
    messages: order.map((id) => rows.get(id as string)),
  };
  for (const key of patchableRoomFields) {
    if (Object.hasOwn(patch.fields, key))
      next[key] = patch.fields[key] ?? undefined;
  }
  return isOrcaRoomSnapshot(next) ? next : undefined;
}

export function matchesOrcaSearch(
  row: OrcaConversation,
  query: string,
): boolean {
  const term = query.trim().toLowerCase();
  if (!term) return true;
  const kindTerms =
    row.kind === "group"
      ? "group bot 群聊"
      : row.kind === "bot"
        ? "direct bot 私聊 单聊"
        : "direct 单聊";
  return `orca ${row.title} ${row.project || ""} ${kindTerms}`
    .toLowerCase()
    .includes(term);
}
