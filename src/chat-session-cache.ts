import {
  orcaRoute,
  orcaTarget,
  type OrcaDraft,
  type OrcaRoomSnapshot,
} from "./orca-chat-model.ts";
import { createChatComposerStore } from "./chat-composer-store.ts";
import { createChatPageReader } from "./chat-page-reader.ts";
import {
  createHistoryCache,
  historyCacheKey,
  HISTORY_CACHE_ROWS,
} from "./chat-history-cache.ts";
import {
  mergeMessages,
  type ChatMessage,
  type ChatSession,
  type Cursor,
  type Group,
  type NativeEvent,
} from "./api.ts";
import type { GroupHistorySnapshot } from "./issue-group-room.tsx";
import type { ReadingPosition } from "./chat-reading-position.ts";
import { CHAT_DISK_TTL, type ChatDisk } from "./chat-disk.ts";
import type { Agent, Project, Runtime } from "./api.ts";
import type {
  AgentProfile,
  Project as ManagedProject,
} from "../contracts/management/index.ts";
import {
  createChatPreviewStorage,
  CHAT_PREVIEW_TTL,
} from "./chat-preview-storage.ts";

export type DirectHistorySnapshot = {
  messages: ChatMessage[];
  cursors: Record<string, Cursor | null>;
  // Pushes are visible immediately but cannot prove a REST history gap is filled.
  confirmedIds?: string[];
};
type ChatShellSnapshot = {
  core: { agents: AgentProfile[]; projects: ManagedProject[] };
  data: { agents: Agent[]; projects: Project[]; runtimes: Runtime[] };
};

// One bounded store per authenticated connection/principal/scope/generation.
// A tab preview is restored only after this owner's identity is server-confirmed.
export function createChatSessionCache(
  owner = "",
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  now = Date.now,
  disk?: ChatDisk,
) {
  const pages = createChatPageReader();
  const composers = createChatComposerStore(storage);
  const preview = createChatPreviewStorage(
    owner,
    owner ? storage : undefined,
    now,
    disk,
  );
  const object = (v: unknown): v is Record<string, any> =>
    !!v && typeof v === "object" && !Array.isArray(v);
  const messages = (v: unknown) =>
    Array.isArray(v) &&
    v.every(
      (m) =>
        object(m) &&
        typeof m.id === "string" &&
        typeof m.content === "string" &&
        ["user", "assistant"].includes(m.role),
    );
  const make = <T>(
    name: string,
    valid: (v: unknown) => v is T,
    bounds = {},
    normalize: (v: T) => T = (v) => v,
  ) =>
    preview.bind(
      name,
      createHistoryCache<T>({
        ttl: disk ? CHAT_DISK_TTL : CHAT_PREVIEW_TTL,
        now,
        ...bounds,
        initial: preview.initial(name, valid, normalize),
      }),
      valid,
      normalize,
    );
  const checkedGroups = new WeakMap<object, number>();
  const listeners = new Map<string, Set<() => void>>();
  type HistoryListener = (kind: "direct" | "group", key: string) => void;
  const observers = new Set<HistoryListener>();
  const notify = (kind: "direct" | "group", key: string) => {
    for (const listener of observers) listener(kind, key);
    for (const listener of listeners.get(`${kind}:${key}`) || []) listener();
  };
  const directBucket = make<DirectHistorySnapshot>(
    "direct",
    (v): v is DirectHistorySnapshot =>
      object(v) &&
      messages(v.messages) &&
      object(v.cursors) &&
      (v.confirmedIds === undefined ||
        (Array.isArray(v.confirmedIds) &&
          v.confirmedIds.every((id: unknown) => typeof id === "string"))),
    { maxEntries: 128, maxBytes: 16 * 1024 * 1024 },
  );
  const deniedDirect = new Set<string>();
  const direct = {
    ...directBucket,
    set(
      key: string,
      value: DirectHistorySnapshot,
      source: "view" | "sync" | "push" = "view",
    ) {
      const pending = directBucket.get(key)?.confirmedIds;
      if (source === "view" && pending && !value.confirmedIds)
        value = { ...value, confirmedIds: pending };
      if (value.confirmedIds) {
        const ids = new Set(value.messages.map((m) => m.id));
        value = {
          ...value,
          confirmedIds: value.confirmedIds.filter((id) => ids.has(id)),
        };
      }
      if (source === "sync") deniedDirect.delete(key);
      directBucket.set(key, value);
      if (source !== "view") notify("direct", key);
    },
    delete(key: string) {
      try {
        composers.invalidateRoom("direct", JSON.parse(key)[3]);
      } catch {}
      deniedDirect.add(key);
      directBucket.delete(key);
      notify("direct", key);
    },
  };
  // Retain only bytes the last successful response allowed this owner to see.
  // A restored preview never grants fresh mutation or execution permissions.
  const groupPreview = (value: GroupHistorySnapshot): GroupHistorySnapshot => {
    const visible = (m: GroupHistorySnapshot["messages"][number]) =>
      !m.automation || value.page.automation_access?.[m.automation.id] === true;
    if (value.messages.every(visible) && value.page.messages.every(visible))
      return value;
    return {
      ...value,
      messages: value.messages.filter(visible),
      page: { ...value.page, messages: value.page.messages.filter(visible) },
    };
  };
  const groupBucket = make<GroupHistorySnapshot>(
    "group",
    (v): v is GroupHistorySnapshot =>
      object(v) &&
      messages(v.messages) &&
      object(v.page) &&
      messages(v.page.messages) &&
      Array.isArray(v.page.turns) &&
      (v.cursor === null || Number.isFinite(v.cursor)) &&
      (v.more === null || Number.isFinite(v.more)),
    { maxEntries: 128, maxBytes: 16 * 1024 * 1024 },
    groupPreview,
  );
  const group = {
    ...groupBucket,
    set(
      key: string,
      value: GroupHistorySnapshot,
      source: "view" | "sync" = "view",
    ) {
      value = groupPreview(value);
      checkedGroups.set(value, now());
      groupBucket.set(key, value);
      if (source !== "view") notify("group", key);
    },
    delete(key: string) {
      try {
        composers.invalidateRoom("group", JSON.parse(key)[3]);
      } catch {}
      groupBucket.delete(key);
      notify("group", key);
    },
  };
  const sessions = make<ChatSession[]>(
    "sessions",
    (v): v is ChatSession[] =>
      Array.isArray(v) &&
      v.every(
        (s) =>
          object(s) && typeof s.id === "string" && typeof s.title === "string",
      ),
    { maxEntries: 1 },
  );
  const groups = make<Group[]>(
    "groups",
    (v): v is Group[] =>
      Array.isArray(v) &&
      v.every(
        (g) =>
          object(g) &&
          typeof g.id === "string" &&
          typeof g.title === "string" &&
          Array.isArray(g.agent_ids) &&
          Array.isArray(g.project_ids) &&
          object(g.lanes),
      ),
    { maxEntries: 1 },
  );
  const orcaRooms = make<OrcaRoomSnapshot>(
    "orca-rooms",
    (v): v is OrcaRoomSnapshot =>
      object(v) &&
      typeof v.title === "string" &&
      Array.isArray(v.messages) &&
      v.messages.every(
        (m) =>
          object(m) &&
          typeof m.id === "string" &&
          typeof m.text === "string" &&
          typeof m.author === "string" &&
          ["user", "assistant"].includes(m.role),
      ),
    { maxEntries: 32, maxBytes: 4 * 1024 * 1024 },
    (value) => ({
      ...value,
      working: false,
      stopToken: undefined,
      queued: undefined,
      queuePaused: undefined,
    }),
  );
  const orcaDrafts = make<OrcaDraft>(
    "orca-drafts",
    (value): value is OrcaDraft =>
      object(value) && typeof value.text === "string",
    { maxEntries: 32, maxBytes: 1024 * 1024 },
  );
  const positions = make<ReadingPosition>(
    "positions",
    (v): v is ReadingPosition =>
      object(v) &&
      typeof v.following === "boolean" &&
      Number.isFinite(v.offset) &&
      Number.isFinite(v.scrollTop),
    {
      maxEntries: 24,
      maxBytes: 64 * 1024,
    },
  );
  const reads = make<string>(
    "reads",
    (v): v is string => typeof v === "string",
    {
      maxEntries: 200,
      maxBytes: 128 * 1024,
    },
  );
  const shell = make<ChatShellSnapshot>(
    "shell",
    (v): v is ChatShellSnapshot =>
      object(v) &&
      object(v.core) &&
      object(v.data) &&
      [
        v.core.agents,
        v.core.projects,
        v.data.agents,
        v.data.projects,
        v.data.runtimes,
      ].every(
        (rows) =>
          Array.isArray(rows) &&
          rows.every((row) => object(row) && typeof row.id === "string"),
      ),
    { maxEntries: 1, maxBytes: 512 * 1024 },
  );
  return {
    pages,
    composers,
    onHistory(listener: HistoryListener) {
      observers.add(listener);
      return () => {
        observers.delete(listener);
      };
    },
    subscribe(kind: "direct" | "group", key: string, listener: () => void) {
      const id = `${kind}:${key}`,
        set = listeners.get(id) || new Set();
      listeners.set(id, set);
      set.add(listener);
      return () => {
        set.delete(listener);
        if (!set.size) listeners.delete(id);
      };
    },
    ingest(principal: string, workspace: string, event: NativeEvent) {
      const p = event.payload || {},
        id = p.chat_session_id;
      if (
        event.type !== "chat:message" ||
        typeof id !== "string" ||
        !sessions
          .get("list")
          ?.some((s) => s.id === id && s.status !== "archived") ||
        typeof p.message_id !== "string" ||
        !p.message_id ||
        !["user", "assistant"].includes(String(p.role)) ||
        typeof p.content !== "string" ||
        typeof p.created_at !== "string" ||
        !Number.isFinite(Date.parse(p.created_at)) ||
        p.message_kind === "onboarding_kickoff"
      )
        return false;
      const key = historyCacheKey(principal, workspace, "direct", id),
        old = direct.get(key);
      if (deniedDirect.has(key)) return false;
      // Never downgrade a richer REST row (attachments, cards, message kinds).
      if (old?.messages.some((m) => m.id === p.message_id)) return false;
      const message: ChatMessage = {
        id: p.message_id,
        chat_session_id: id,
        role: p.role as ChatMessage["role"],
        content: p.content,
        created_at: p.created_at,
        ...(typeof p.task_id === "string" ? { task_id: p.task_id } : {}),
      };
      const all = mergeMessages(old?.messages || [], [message]),
        kept = all.slice(-HISTORY_CACHE_ROWS);
      const cursors = { ...old?.cursors };
      if (!old || kept.length < all.length)
        cursors[id] = { id: kept[0].id, created_at: kept[0].created_at };
      direct.set(
        key,
        {
          messages: kept,
          cursors,
          confirmedIds:
            old?.confirmedIds ?? old?.messages.map((m) => m.id) ?? [],
        },
        "push",
      );
      return true;
    },
    lastPath: "",
    drawer: undefined as boolean | undefined,
    direct,
    group,
    groupAccessChecked: (snapshot: GroupHistorySnapshot) =>
      checkedGroups.has(snapshot) &&
      now() - checkedGroups.get(snapshot)! < 60_000,
    sessions,
    groups,
    orcaRooms,
    orcaDrafts,
    positions,
    reads,
    shell,
    ready: preview.ready,
    settled: preview.settled,
    release() {
      pages.clear();
      composers.dispose();
      listeners.clear();
      preview.release();
    },
    flush: preview.flush,
    clear() {
      pages.clear();
      composers.clear();
      preview.dispose();
      this.lastPath = "";
      this.drawer = undefined;
      for (const cache of [
        direct,
        group,
        sessions,
        groups,
        orcaRooms,
        orcaDrafts,
        positions,
        reads,
        shell,
      ])
        cache.clear();
    },
  };
}
export type ChatSessionCache = ReturnType<typeof createChatSessionCache>;

export function rememberedChatPath(cache: ChatSessionCache) {
  const orca = orcaTarget(cache.lastPath);
  if (orca) {
    return cache.orcaRooms.get(orcaRoute(orca)) ? cache.lastPath : "/chat";
  }
  const parts = cache.lastPath.split("?")[0].split("/");
  const id = parts[3];
  if (parts[1] !== "chat" || !id) return "/chat";
  const present =
    parts[2] === "direct"
      ? cache.sessions.get("list")?.some((row) => row.id === id)
      : parts[2] === "groups" &&
        cache.groups.get("list")?.some((row) => row.id === id);
  return present ? cache.lastPath : "/chat";
}
