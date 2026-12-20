import { Target } from "lucide-react";
import { useImperativeHandle, type Ref } from "react";
import { ComposerMore, ForwardDraft, BubbleClock, MessageOptions, MessageTime } from "./chat-controls";
import { useChatComposer } from "./use-chat-composer.ts";
import type { SendAttempt } from "./chat-composer-store.ts";
import { nativeEvents } from "./native-events";
import { boundStorageKey } from "./bound-storage";
import { managementKey, chatCachePrincipal } from "./management-client";
import { useChatSessionCache } from "./chat-cache-provider";
import { useChatReadingPosition } from "./use-chat-reading-position";
import { usePageVisible } from "./use-viewport";
import {
  AttachmentUploadProgress,
  useAttachmentUploads,
} from "./attachment-upload-progress";
import { t as translate } from "./i18n.ts";
import { ChatHistoryFrame } from "./chat-history-frame";
import { inlineImageIDs, removeImageReference } from "./inline-attachments";
import { InlineAttachmentMessage } from "./inline-attachment-message";
import { ContextUsageAvatar } from "./context-usage-avatar";
import {
  historyCacheKey,
  HISTORY_FIRST_PAGE,
  HISTORY_CACHE_ROWS,
  type HistoryCache,
} from "./chat-history-cache";
import { GroupRichEditor, type RichEditorHandle } from "./group-rich-editor";
import { AttachmentCard, FilePreview } from "./attachment-preview";
import { reconcileGroupHistory } from "./group-history";
import { AgentAvatar } from "./agent-avatar";
import { BotQuoteCard } from "./orca-quote";
import { GroupBotAvatar } from "./orca-identity";
import {
  groupMemberKeys,
  isOrcaMemberKey,
  orcaGroupAgents,
} from "./group-members";
import type { OrcaBot } from "./orca-chat-model";
import { chatWorking } from "./chat-working";
import { WorkStatus } from "./work-status";
import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  api,
  ApiError,
  errorText,
  jsonBody,
  dateLabel,
  type Attachment,
  type Group,
  type ChatMessage,
  type TaskLog,
} from "./api";
import { newRequestID } from "./request-id";
import { OrcaGoalBanner } from "./orca-goal";
import {
  MAX_ORCA_GOAL_LENGTH,
  orcaGoalCommand,
  type OrcaGoal,
  type OrcaGoalChange,
  type OrcaGoalState,
} from "./orca-chat-model";
import type { AppContext } from "./live";
import { Avatar, Button, Icon, IconButton, Modal } from "./ui";
import { RelatedIssues, NativeChatReply } from "./chat-cards";
import { issueReferences } from "./chat-model";
import {
  groupProject,
  groupRecipient,
  mentionedRecipient,
  WORKSPACE_PROJECT,
} from "./group-chat";

function readDraftFiles(key: string): Attachment[] {
  try {
    const value = JSON.parse(
      sessionStorage.getItem(key + ":attachments") || "[]",
    );
    return Array.isArray(value)
      ? value
          .filter(
            (f) =>
              typeof f?.id === "string" &&
              typeof f.filename === "string" &&
              typeof f.content_type === "string",
          )
          .slice(0, 100)
      : [];
  } catch {
    return [];
  }
}
type QuotedMessage = {
  orca_bot_id?: string;
  id: string;
  speaker?: string;
  content?: string;
  unavailable?: boolean;
  truncated?: boolean;
  automation_id?: string | null;
  attachments?: Attachment[];
};
type Entry = {
  client_id?: string | null;
  reply_to?: string | null;
  quoted_message?: QuotedMessage | null;
  automation?: {
    id: string;
    title: string;
    run_id: string;
    issue_id?: string;
    status: string;
  };
  id: string;
  seq: number;
  role: "user" | "assistant";
  content: string;
  speaker: string;
  agent_id?: string;
  member_source?: "orca";
  orca_bot_id?: string;
  created_at: string;
  comment_id?: string;
  source_session_id?: string;
  task_id?: string;
  turn_id?: string;
  topic_id?: string;
  attachments?: Attachment[];
  failure_reason?: string;
  message_kind?: string;
  external?: boolean;
  handoffs?: {
    can_resume: boolean;
    can_stop: boolean;
    stopped: boolean;
    deliveries: {
      id: string;
      agent_id: string;
      name: string;
      state: string;
      error?: string;
    }[];
    blocked: { agent_id: string; name: string; reason: string }[];
  };
};
type QueueDraft = {
  reply_to?: string | null;
  quoted_message?: QuotedMessage | null;
  id: string;
  content: string;
  attachments: Attachment[];
  agent_id: string;
  project_id?: string;
  topic_id?: string;
  preparation_id?: string;
};
type Turn = {
  id: string;
  user_entry: string;
  state: string;
  agent_id: string;
  agent_name?: string;
  member_source?: "orca";
  orca_bot_id?: string;
  live_preview?: string;
  task_id?: string;
  session_id?: string;
  error?: string;
  send_attempted?: boolean;
  cancel_requested?: boolean;
  edited?: boolean;
  handoff_entry?: string;
  parent_turn?: string;
  context?: {
    bytes: number;
    budget_bytes: number;
    through_seq: number;
    recent: number;
    related: number;
    fresh_session: boolean;
    prompt_bytes?: number;
  };
};
type Page = {
  group?: Group;
  automation_access?: Record<string, boolean>;
  draft_restores?: QueueDraft[];
  backend: "issue" | "legacy";
  issue_id?: string;
  identifier?: string;
  phase?: string;
  error?: string;
  messages: Entry[];
  turns: Turn[];
  orca_goals?: GroupGoal[];
  has_more?: boolean;
  next_before?: number | null;
  next_after?: number | null;
  latest_seq?: number;
  memory?: {
    pinned: string;
    revision: number;
    through: number;
    items: { seq: number; speaker: string; excerpt: string }[];
  };
};
type GroupGoal = OrcaGoal & {
  agent_id: string;
  bot_name: string;
  request_id: string;
  running: boolean;
  cleared?: boolean;
  live_turn_id?: string;
  live_preview?: string;
};
type GroupGoalChange = OrcaGoalChange | { kind: "stop" };
type GroupGoalRequest = {
  requestId: string;
  agent_id: string;
  change: GroupGoalChange;
};
export type GroupHistorySnapshot = {
  page: Page;
  messages: Entry[];
  more: number | null;
  cursor: number | null;
};
const ended = new Set(["completed", "failed", "cancelled"]);
export function IssueGroupRoom({
  historyCache,
  taskLogs = {},
  ctx,
  group,
  orcaBots = [],
  onBotProfile,
  onQuoteSettings,
  selectMember,
  onSettings,
  onResources,
  onAutomations,
  onInfo,
  onDesktop,
  onFiles,
  desktopAvailable,
  infoOpen,
  composerHandle,
  onMenu,
  onIssue,
  onRefresh,
  renderText,
}: {
  historyCache?: HistoryCache<GroupHistorySnapshot>;
  taskLogs?: Record<string, TaskLog[]>;
  ctx: AppContext;
  group: Group;
  orcaBots?: OrcaBot[];
  onBotProfile: (id: string) => void;
  onQuoteSettings: (id: string, quick: boolean) => void;
  selectMember?: Ref<(id: string) => boolean>;
  onSettings: () => void;
  onResources?: () => void;
  onAutomations?: () => void;
  onInfo?: () => void;
  onDesktop?: () => void;
  onFiles?: () => void;
  desktopAvailable?: boolean;
  infoOpen?: boolean;
  composerHandle?: ReactNode;
  onMenu: () => void;
  onIssue: (id: string) => void;
  onRefresh: () => unknown;
  renderText: (text: string) => ReactNode;
}) {
  const memberKeys = groupMemberKeys(group);
  const memberBots = orcaBots.filter((bot) => memberKeys.includes(`orca:bot:${bot.id}`));
  const groupAgents = [
    ...ctx.agents,
    ...orcaGroupAgents(orcaBots, group.members),
  ];
  const pageVisible = usePageVisible();
  const cache = useChatSessionCache();
  const attachmentUploads = useAttachmentUploads(
    managementKey(ctx.management.client.context, "group", group.id),
    ctx.workspace.id,
  );
  const base = `/app/groups/${group.id}`,
    ws = ctx.workspace.id;
  const key = boundStorageKey(
    sessionStorage,
    ctx.management.client.context,
    "issue-group-draft",
    `issue-group-draft:${ctx.user.id}:${ws}:${group.id}`,
    group.id,
    [
      ":attachments",
      ":queue-edit",
      ":recipient",
      ":project",
      ":preparation",
      ":quote",
    ],
  );
  const snapshotKey = historyCacheKey(
    chatCachePrincipal(ctx.management.client.context),
    ws,
    "group",
    group.id,
  );
  const [acceptedTurns, setAcceptedTurns] = useState<Turn[]>([]);
  const refreshAgain = useRef(false);
  const turnLinks = useRef<Turn[]>([]);
  const [cached] = useState(() => historyCache?.get(snapshotKey));
  const [checkingCache, setCheckingCache] = useState(!!cached),
    [validated, setValidated] = useState(false);
  const [page, setPage] = useState<Page | null>(
      cached
        ? {
            ...cached.page,
            turns: cache.groupAccessChecked(cached) ? cached.page.turns : [],
            draft_restores: [],
            // Stored messages have already been filtered to the last visible
            // preview. This map is not a fresh authorization for any action.
            automation_access: cached.page.automation_access,
          }
        : null,
    ),
    [messages, setMessages] = useState<Entry[]>(cached?.messages || []),
    [error, setError] = useState(""),
    [readError, setReadError] = useState(""),
    [busy, setBusy] = useState(""),
    [catchingUp, setCatchingUp] = useState(false);
  type DraftFile = Attachment & { owned?: boolean };
  type GroupDraft = {
    restores: string[];
    text: string;
    files: DraftFile[];
    quote: QuotedMessage | null;
    recipient: string;
    project: string;
    topic: string;
    preparation: string;
    queueDraft: QueueDraft | null;
  };
  const sendKey = managementKey(
      ctx.management.client.context,
      "composer-group",
      group.id,
    ),
    composers = cache.composers;
  const composer = useChatComposer<GroupDraft>(
    composers,
    sendKey,
    () => {
      let queueDraft: QueueDraft | null = null,
        quote: QuotedMessage | null = null;
      try {
        queueDraft = JSON.parse(
          sessionStorage.getItem(key + ":queue-edit") || "null",
        );
      } catch {}
      try {
        quote =
          queueDraft?.quoted_message ||
          JSON.parse(sessionStorage.getItem(key + ":quote") || "null");
      } catch {}
      const files =
        queueDraft?.attachments?.map((f) => ({ ...f, owned: false })) ||
        readDraftFiles(key);
      let restores: string[] = queueDraft ? [queueDraft.id] : [];
      try {
        const saved = JSON.parse(
          sessionStorage.getItem(key + ":restores") || "[]",
        );
        if (Array.isArray(saved))
          restores = [
            ...new Set([
              ...restores,
              ...saved.filter((id): id is string => typeof id === "string"),
            ]),
          ].slice(-256);
      } catch {}
      const text = sessionStorage.getItem(key) || "";
      let recipient = queueDraft?.agent_id || "";
      if (!recipient)
        try {
          recipient = files.length || quote?.orca_bot_id
            ? sessionStorage.getItem(key + ":recipient") || ""
            : mentionedRecipient(text, group, groupAgents) || "";
        } catch {}
      return {
        restores,
        text,
        files,
        quote,
        recipient,
        project:
          queueDraft?.project_id ||
          (files.length
            ? sessionStorage.getItem(key + ":project") || WORKSPACE_PROJECT
            : queueDraft
              ? WORKSPACE_PROJECT
              : ""),
        topic: queueDraft?.topic_id || "",
        preparation:
          queueDraft?.preparation_id ||
          sessionStorage.getItem(key + ":preparation") ||
          "",
        queueDraft,
      };
    },
    (value) => {
      sessionStorage.setItem(key + ":restores", JSON.stringify(value.restores));
      sessionStorage.setItem(key, value.text);
      sessionStorage.setItem(key + ":attachments", JSON.stringify(value.files));
      sessionStorage.setItem(key + ":preparation", value.preparation);
      sessionStorage.setItem(
        key + ":recipient",
        groupRecipient(group, value.recipient),
      );
      sessionStorage.setItem(
        key + ":project",
        groupProject(group, value.project) || WORKSPACE_PROJECT,
      );
      if (value.quote)
        sessionStorage.setItem(key + ":quote", JSON.stringify(value.quote));
      else sessionStorage.removeItem(key + ":quote");
      if (value.queueDraft)
        sessionStorage.setItem(
          key + ":queue-edit",
          JSON.stringify({
            ...value.queueDraft,
            content: value.text,
            reply_to: value.quote?.id || null,
            quoted_message: value.quote,
            attachments: value.files,
            agent_id: groupRecipient(group, value.recipient),
            project_id: groupProject(group, value.project) || null,
            topic_id: value.topic,
            preparation_id: value.preparation,
          }),
        );
      else sessionStorage.removeItem(key + ":queue-edit");
    },
  );
  const {
    text: draft,
    files,
    quote,
    recipient,
    project,
    topic,
    preparation,
    queueDraft,
  } = composer.draft;
  function field<K extends keyof GroupDraft>(
    name: K,
    value: GroupDraft[K] | ((old: GroupDraft[K]) => GroupDraft[K]),
  ) {
    composers.edit<GroupDraft>(sendKey, (old) => ({
      ...old,
      [name]:
        typeof value === "function"
          ? (value as (v: GroupDraft[K]) => GroupDraft[K])(old[name])
          : value,
    }));
  }
  const setDraft = (v: string | ((old: string) => string)) => field("text", v),
    setFiles = (v: DraftFile[] | ((old: DraftFile[]) => DraftFile[])) =>
      field("files", v),
    setQuote = (v: QuotedMessage | null) => field("quote", v),
    setRecipient = (v: string) => field("recipient", v),
    setProject = (v: string) => field("project", v),
    setTopic = (v: string) => field("topic", v),
    setPreparation = (v: string) => field("preparation", v),
    setQueueDraft = (v: QueueDraft | null) => field("queueDraft", v);
  const [more, setMore] = useState<number | null>(cached?.more || null);
  const sending = composer.attempt?.phase === "pending";
  const draftInput = useRef<RichEditorHandle>(null);
  const composerSnapshot = useRef({ draft, files, quote });
  composerSnapshot.current = { draft, files, quote };
  const appliedQueueDrafts = {
    current: {
      has: (id: string) =>
        composers.get<GroupDraft>(sendKey).draft.restores.includes(id),
      add: (id: string) =>
        composers.edit<GroupDraft>(sendKey, (old) => ({
          ...old,
          restores: [...new Set([...old.restores, id])].slice(-256),
        })),
    },
  };
  const [previewFile, setPreviewFile] = useState<Attachment | null>(null);
  const [memoryOpen, setMemoryOpen] = useState(false),
    [memoryText, setMemoryText] = useState(""),
    [memoryRevision, setMemoryRevision] = useState(0);
  const renderAttachment = (file: Attachment) => (
    <AttachmentCard file={file} ctx={ctx} onOpen={setPreviewFile} />
  );
  const shownMessages = messages.filter(
    (m) => !m.automation || page?.automation_access?.[m.automation.id] === true,
  );
  const quotedBot = quote?.orca_bot_id && !quote.unavailable && !quote.automation_id
    ? memberBots.find((bot) => bot.id === quote.orca_bot_id)
    : undefined;
  const receiver = groupRecipient(group, recipient),
    activeProject = groupProject(group, project);
  const orcaRecipient = isOrcaMemberKey(receiver);
  const [goalModeFor, setGoalModeFor] = useState("");
  const [goalSupport, setGoalSupport] = useState("");
  const [goalBusy, setGoalBusy] = useState(false);
  const goalInFlight = useRef(false);
  const goalMode = goalModeFor === receiver;
  const goalLabel = translate(goalMode ? "退出目标模式" : "按目标推进工作");
  const goalStorage = key + ":orca-goal";
  const [pendingGoal, setPendingGoal] = useState<GroupGoalRequest | null>(
    () => {
      try {
        return JSON.parse(sessionStorage.getItem(goalStorage) || "null");
      } catch {
        return null;
      }
    },
  );
  const goals = page?.orca_goals ?? [];
  useEffect(() => {
    if (
      !orcaRecipient ||
      !group.orca_members_enabled ||
      !validated ||
      group.status === "archived"
    )
      return;
    const controller = new AbortController();
    void api<OrcaGoalState>(
      `${base}/orca-goal?agent_id=${encodeURIComponent(receiver)}`,
      ws,
      { signal: controller.signal },
    )
      .then((value) => {
        if (!controller.signal.aborted)
          setGoalSupport(value.supported ? receiver : "");
      })
      .catch(() => {
        if (!controller.signal.aborted) setGoalSupport("");
      });
    return () => {
      controller.abort();
      setGoalSupport("");
    };
  }, [
    base,
    ws,
    receiver,
    orcaRecipient,
    validated,
    group.status,
    group.orca_members_enabled,
  ]);
  useEffect(() => {
    if (
      !pendingGoal ||
      !page?.orca_goals?.some(
        (goal) => goal.request_id === pendingGoal.requestId,
      )
    )
      return;
    sessionStorage.removeItem(goalStorage);
    setPendingGoal(null);
  }, [goalStorage, page?.orca_goals, pendingGoal]);
  const live = useRef(true),
    flight = useRef<Promise<void> | null>(null),
    uploadRef = useRef<HTMLInputElement>(null),
    scroll = useRef<HTMLDivElement>(null),
    autoScroll = useRef(true),
    lastChange = useRef(""),
    paginationInitialized = useRef(!!cached),
    syncCursor = useRef<number | null>(cached?.cursor ?? null);
  useChatReadingPosition(
    snapshotKey,
    scroll,
    autoScroll,
    !!page && messages.length > 0,
  );
  useEffect(() => {
    const menus = () =>
      document.querySelectorAll<HTMLDetailsElement>(
        ".issue-group-room .group-record-menu, .issue-group-room .group-send-options, .issue-group-room .group-emoji-menu, .issue-group-room .group-message-details",
      );
    const closeOutside = (event: PointerEvent) =>
      menus().forEach((menu) => {
        if (!menu.contains(event.target as Node)) menu.open = false;
      });
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape")
        menus().forEach((menu) => {
          if (menu.open) {
            menu.open = false;
            menu.querySelector<HTMLElement>("summary")?.focus();
          }
        });
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [group.id]);
  const merge = (old: Entry[], rows: Entry[]) =>
    [...new Map([...old, ...rows].map((m) => [m.id, m])).values()].sort(
      (a, b) => a.seq - b.seq,
    );
  const refreshController = useRef<AbortController | null>(null);
  const retry = useRef({ failures: 0, after: 0 });
  const refresh = useCallback(
    async (automatic = false) => {
      if (automatic && (document.hidden || Date.now() < retry.current.after))
        return;
      if (flight.current) {
        if (!automatic) refreshAgain.current = true;
        return flight.current;
      }
      const controller = new AbortController();
      refreshController.current = controller;
      // Workspace and Issue access are checked sequentially (30s each upstream).
      // Cover their budget without keeping requests alive after navigation.
      const signal = () =>
        AbortSignal.any([controller.signal, AbortSignal.timeout(65000)]);
      const promise = (async () => {
        try {
          const next = await cache.pages.read<Page>(
            base + `/conversation?limit=${HISTORY_FIRST_PAGE}`,
            ws,
            signal(),
          );
          if (!live.current || controller.signal.aborted) return;
          setPage(next);
          setMessages((old) => merge(old, next.messages));
          setCheckingCache(false);
          setValidated(true);
          composers.allow(sendKey);
          const unresolved = composers.get<GroupDraft>(sendKey).attempt;
          const accepted =
            unresolved &&
            next.messages.find(
              (m) => m.client_id === unresolved.id && m.turn_id,
            );
          if (unresolved && accepted)
            acceptSubmission(unresolved, {
              turn_id: accepted.turn_id!,
              message: accepted,
            });
          setCatchingUp(
            !!(
              syncCursor.current !== null &&
              next.latest_seq &&
              next.latest_seq > syncCursor.current &&
              next.next_before &&
              !next.messages.some((m) => m.seq <= syncCursor.current!)
            ),
          );
          const update = await reconcileGroupHistory(
            next,
            syncCursor.current,
            (after, through) =>
              api<Page>(
                base +
                  `/conversation?after=${after}&through=${through}&limit=100`,
                ws,
                { signal: signal() },
              ),
          );
          if (!live.current || controller.signal.aborted) return;
          retry.current = { failures: 0, after: Date.now() + 2500 };
          syncCursor.current = update.cursor;
          setCatchingUp(update.catchingUp);
          setPage(next);
          setAcceptedTurns((old) =>
            old.filter((t) => !next.turns.some((row) => row.id === t.id)),
          );
          setCheckingCache(false);
          setValidated(true);
          setMessages((old) => merge(old, update.messages));
          const unsettled = composers.get<GroupDraft>(sendKey).attempt;
          const confirmed =
            unsettled &&
            update.messages.find(
              (m) => m.client_id === unsettled.id && m.turn_id,
            );
          if (unsettled && confirmed)
            acceptSubmission(unsettled, {
              turn_id: confirmed.turn_id!,
              message: confirmed,
            });
          if (!paginationInitialized.current) {
            setMore(next.next_before || null);
            paginationInitialized.current = true;
          }
          setReadError("");
          const signature = JSON.stringify([
            next.group?.revision,
            update.cursor,
            next.messages.at(-1)?.comment_id,
            next.turns.map((t) => [t.id, t.state]),
          ]);
          if (lastChange.current !== signature) {
            lastChange.current = signature;
            const latest = update.messages.at(-1);
            if (latest && cache.reads.get(snapshotKey) !== String(latest.seq))
              void api(base + "/read", ws, jsonBody({ seq: latest.seq }))
                .then(() => {
                  if (Number(cache.reads.get(snapshotKey) || 0) < latest.seq)
                    cache.reads.set(snapshotKey, String(latest.seq));
                  return onRefresh();
                })
                .catch(() => {});
          }
        } catch (e) {
          if (live.current && !controller.signal.aborted) {
            retry.current.failures++;
            retry.current.after =
              Date.now() +
              Math.min(30000, 2500 * 2 ** Math.min(retry.current.failures, 4));
            setReadError(errorText(e));
            setCheckingCache(false);
            if (
              typeof e === "object" &&
              e &&
              "status" in e &&
              [401, 403, 404, 410].includes(Number(e.status))
            ) {
              retry.current.after = Infinity;
              composers.invalidate(sendKey);
              historyCache?.delete(snapshotKey);
              cache.positions.delete(snapshotKey);
              cache.reads.delete(snapshotKey);
              setValidated(false);
              setMessages([]);
              setAcceptedTurns([]);
              setPage(null);
              setMore(null);
              syncCursor.current = null;
              paginationInitialized.current = false;
            }
          }
        }
      })().finally(() => {
        if (flight.current === promise) flight.current = null;
        if (refreshController.current === controller)
          refreshController.current = null;
        if (refreshAgain.current && live.current && !document.hidden) {
          refreshAgain.current = false;
          queueMicrotask(() => {
            if (live.current) void refresh();
          });
        }
      });
      flight.current = promise;
      return promise;
    },
    [base, ws, historyCache, snapshotKey],
  );
  useEffect(() => {
    if (!validated || !page) return;
    const kept = messages.slice(-HISTORY_CACHE_ROWS);
    historyCache?.set(snapshotKey, {
      page: {
        ...page,
        orca_goals: undefined,
        turns: page.turns.map(({ live_preview, ...turn }) => turn),
      },
      messages: kept,
      more: kept.length < messages.length ? kept[0]?.seq || more : more,
      cursor: syncCursor.current,
    });
  }, [messages, page, more, validated, historyCache, snapshotKey]);
  useEffect(
    () =>
      cache.subscribe("group", snapshotKey, () => {
        const snapshot = historyCache?.get(snapshotKey);
        if (!snapshot) {
          setMessages([]);
          setPage(null);
          setValidated(false);
          return;
        }
        setMessages((old) => merge(old, snapshot.messages));
        setPage({ ...snapshot.page, draft_restores: [] });
        setMore(snapshot.more);
        setCheckingCache(false);
      }),
    [cache, historyCache, snapshotKey],
  );
  useEffect(() => {
    live.current = true;
    void refresh();
    const timer = setInterval(() => void refresh(true), 2500);
    return () => {
      live.current = false;
      clearInterval(timer);
      refreshController.current?.abort();
      flight.current = null;
    };
  }, [refresh]);
  useEffect(() => {
    if (!pageVisible) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const invalidate = () => {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        void refresh();
      }, 75);
    };
    const stop = nativeEvents.subscribe(
      ctx.management.client.context,
      (frame) => {
        const p = frame.payload || {};
        if (
          frame.type === "chat:group_turn_stream" &&
          p.group_id === group.id &&
          typeof p.text === "string"
        ) {
          const text = p.text;
          setPage((current) => {
            if (!current) return current;
            if (p.goal === true) {
              return {
                ...current,
                orca_goals: current.orca_goals?.map((goal) =>
                  goal.running &&
                  !goal.cleared &&
                  goal.agent_id === p.agent_id &&
                  goal.request_id === p.request_id &&
                  typeof p.turn_id === "string"
                    ? { ...goal, live_preview: text, live_turn_id: p.turn_id }
                    : goal,
                ),
              };
            }
            return {
              ...current,
              turns: current.turns.map((turn) =>
                turn.id === p.turn_id &&
                turn.state === "running" &&
                turn.member_source === "orca" &&
                !turn.cancel_requested
                  ? { ...turn, live_preview: text }
                  : turn,
              ),
            };
          });
          return;
        }
        if (
          (frame.type === "chat:group_updated" && p.group_id === group.id) ||
          (/^task:/.test(frame.type) &&
            frame.type !== "task:message" &&
            turnLinks.current.some((t) => t.task_id === p.task_id))
        )
          invalidate();
      },
    );
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [
    managementKey(ctx.management.client.context, "events"),
    group.id,
    refresh,
    pageVisible,
  ]);
  useEffect(() => {
    if (ctx.connected && pageVisible) void refresh();
  }, [ctx.connected, pageVisible, refresh]);
  useEffect(() => {
    if (!pageVisible) refreshController.current?.abort();
    else void refresh();
  }, [pageVisible, refresh]);
  useEffect(() => {
    if (autoScroll.current && scroll.current)
      scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [messages, page?.turns, taskLogs]);
  const run = async (name: string, action: () => Promise<void>) => {
    if (busy || !validated || composers.get<GroupDraft>(sendKey).attempt)
      return;
    setBusy(name);
    setError("");
    try {
      await action();
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };
  const [stoppingChain, setStoppingChain] = useState(false);
  async function stopChain(id: string) {
    if (!validated || stoppingChain) return;
    setStoppingChain(true);
    try {
      await api(base + `/turns/${id}/stop-chain`, ws, jsonBody({}));
      await refresh();
    } catch (error) {
      setError(errorText(error));
    } finally {
      setStoppingChain(false);
    }
  }
  async function applyQueueDraft(restored: QueueDraft) {
    if (!appliedQueueDrafts.current.has(restored.id)) {
      if (
        composerSnapshot.current.draft.trim() ||
        composerSnapshot.current.files.length ||
        composerSnapshot.current.quote
      )
        throw Error(translate("输入框已有草稿，请先处理后再恢复待发消息。"));
      composers.edit<GroupDraft>(sendKey, (old) => ({
        ...old,
        text: restored.content,
        queueDraft: restored,
        quote:
          restored.quoted_message ||
          (restored.reply_to
            ? { id: restored.reply_to, unavailable: true }
            : null),
        files: (restored.attachments || []).map((f) => ({
          ...f,
          owned: false,
        })),
        recipient: restored.agent_id,
        project: restored.project_id || WORKSPACE_PROJECT,
        topic: restored.topic_id || "",
        preparation: restored.preparation_id || "",
      }));
      appliedQueueDrafts.current.add(restored.id);
    }
    await api(base + `/turns/${restored.id}/edit-draft`, ws, {
      method: "DELETE",
    });
    if (live.current) await refresh();
  }
  function acceptSubmission(
    attempt: SendAttempt<GroupDraft>,
    result: { turn_id: string; message: Entry },
  ) {
    const bound = attempt.payload.attachment_ids as string[];
    const accepted = composers.acknowledge<GroupDraft>(
      sendKey,
      attempt,
      (current, snapshot, unchanged) => ({
        ...current,
        text: unchanged
          ? ""
          : bound.reduce(
              (text, id) => removeImageReference(text, id),
              current.text,
            ),
        files: current.files.filter((f) => !bound.includes(f.id)),
        quote: unchanged ? null : current.quote,
        recipient: unchanged ? "" : current.recipient,
        preparation:
          current.preparation === snapshot.preparation
            ? ""
            : current.preparation,
        queueDraft:
          current.queueDraft?.id === snapshot.queueDraft?.id
            ? null
            : current.queueDraft,
        topic:
          current.topic === snapshot.topic && !snapshot.topic
            ? result.message.topic_id || result.message.id
            : current.topic,
      }),
    );
    if (!accepted) return false;
    const old = historyCache?.get(snapshotKey);
    if (old)
      cache.group.set(
        snapshotKey,
        {
          ...old,
          messages: merge(old.messages, [result.message]),
          page: {
            ...old.page,
            messages: merge(old.page.messages, [result.message]),
          },
        },
        "sync",
      );
    if (live.current) {
      setMessages((old) => merge(old, [result.message]));
      setAcceptedTurns((old) => [
        ...old.filter((t) => t.id !== result.turn_id),
        {
          id: result.turn_id,
          user_entry: result.message.id,
          agent_id: attempt.payload.agent_id,
          state: "saving",
        },
      ]);
    }
    return true;
  }
  async function send(retryOriginal = false) {
    const state = composers.get<GroupDraft>(sendKey),
      submitted = state.draft;
    const submittedReceiver = groupRecipient(group, submitted.recipient),
      submittedProject = groupProject(group, submitted.project);
    if (
      busy ||
      !validated ||
      waiting ||
      group.status === "archived" ||
      attachmentUploads.running ||
      state.composing ||
      (retryOriginal
        ? state.attempt?.phase !== "uncertain"
        : !!state.attempt) ||
      (!retryOriginal && !state.draft.text.trim() && !state.draft.files.length)
    )
      return;
    const content = submitted.text.trim() || translate("请查看附件。");
    const command =
      !retryOriginal &&
      (orcaGoalCommand(content) ||
        (goalMode ? { kind: "set" as const, objective: content } : undefined));
    if (command) {
      if (goalSupport !== submittedReceiver || !group.orca_members_enabled) {
        setError(translate("当前成员不支持目标模式。"));
        return;
      }
      if (command.kind === "compose" || command.kind === "edit") {
        startGoalDraft(
          submittedReceiver,
          command.kind === "edit"
            ? goals.find((row) => row.agent_id === submittedReceiver)?.objective
            : "",
        );
        return;
      }
      if (submitted.files.length) {
        setError(translate("请先移除附件，再设定目标。"));
        return;
      }
      if (await requestGoal(submittedReceiver, command)) {
        setDraft("");
        setGoalModeFor("");
      }
      return;
    }
    let target = submittedReceiver;
    if (!retryOriginal) {
      try {
        target =
          mentionedRecipient(content, group, groupAgents, submittedReceiver) ||
          submittedReceiver;
      } catch (error) {
        setError(errorText(error));
        return;
      }
      if (
        isOrcaMemberKey(target) &&
        (submitted.files.length || submitted.preparation)
      ) {
        setError(translate("Orca Bot 群消息仅支持文本"));
        return;
      }
    }
    if (
      !retryOriginal &&
      submitted.files.length &&
      target !== submittedReceiver
    ) {
      setError(translate("附件已绑定接收者，请先移除附件再切换成员。"));
      return;
    }
    const payload = {
      content,
      reply_to: submitted.quote?.id || null,
      agent_id: target,
      project_id: submittedProject || null,
      topic_id: submitted.topic || null,
      attachment_ids: submitted.files.map((f) => f.id),
      preparation_id: submitted.preparation || null,
    };
    const attempt = retryOriginal
      ? composers.retry<GroupDraft>(sendKey)
      : composers.begin<GroupDraft>(sendKey, payload);
    if (!attempt) return;
    try {
      const result = await api<{ turn_id: string; message: Entry }>(
        base + "/messages",
        ws,
        jsonBody({ ...attempt.payload, client_id: attempt.id }),
      );
      if (
        !result?.turn_id ||
        typeof result.turn_id !== "string" ||
        typeof result.message?.id !== "string" ||
        !result.message.id ||
        !Number.isSafeInteger(result.message.seq) ||
        result.message.seq < 1 ||
        typeof result.message.content !== "string" ||
        result.message.role !== "user" ||
        typeof result.message.created_at !== "string" ||
        !Number.isFinite(Date.parse(result.message.created_at))
      )
        throw new ApiError(
          translate("未收到完整的发送确认，请刷新聊天记录核对。"),
          502,
          true,
        );
      if (!acceptSubmission(attempt, result)) return;
      if (live.current) void refresh();
    } catch (error) {
      composers.fail(
        sendKey,
        attempt,
        errorText(error),
        error instanceof ApiError && error.uncertain,
      );
    }
  }
  function startGoalDraft(agent: string, objective?: string) {
    if (files.length) {
      setError(translate("请先移除附件，再设定目标。"));
      return;
    }
    if (controlsLocked) return;
    if (
      objective !== undefined &&
      draft.trim() &&
      !["/goal", "/goal edit"].includes(draft.trim().toLowerCase())
    ) {
      setError(translate("请先发送或清空草稿，再编辑目标。"));
      return;
    }
    setRecipient(agent);
    setGoalModeFor(agent);
    if (objective !== undefined) setDraft(objective);
    draftInput.current?.focus();
  }

  async function requestGoal(
    agent: string,
    change: GroupGoalChange,
    retry?: GroupGoalRequest,
  ) {
    if (goalInFlight.current || !validated || waiting || busy) return false;
    if (
      change.kind === "set" &&
      (!change.objective.trim() ||
        change.objective.length > MAX_ORCA_GOAL_LENGTH)
    ) {
      setError(translate("目标须为 1 至 4000 个字符。"));
      return false;
    }
    if (change.kind === "set" && pendingGoal && !retry) {
      setError(translate("目标操作结果待确认，请同步状态后重试。"));
      return false;
    }
    const operation = retry ?? {
      requestId: `${Date.now()}-${newRequestID().replaceAll("-", "")}`,
      agent_id: agent,
      change,
    };
    goalInFlight.current = true;
    setGoalBusy(true);
    setError("");
    if (change.kind === "set") {
      setPendingGoal(operation);
      sessionStorage.setItem(goalStorage, JSON.stringify(operation));
    }
    try {
      await api(`${base}/orca-goal`, ws, jsonBody(operation));
      if (change.kind === "set") {
        sessionStorage.removeItem(goalStorage);
        setPendingGoal(null);
      }
      await refresh();
      return true;
    } catch (error) {
      if (
        change.kind === "set" &&
        error instanceof ApiError &&
        !error.uncertain &&
        !retry
      ) {
        sessionStorage.removeItem(goalStorage);
        setPendingGoal(null);
      }
      setError(errorText(error));
      return false;
    } finally {
      goalInFlight.current = false;
      setGoalBusy(false);
    }
  }
  async function removeFile(file: DraftFile) {
    if (composers.get<GroupDraft>(sendKey).attempt)
      throw Error(translate("消息发送结果待确认，附件暂时不能修改。"));
    try {
      if (file.owned === true)
        await api("/api/attachments/" + file.id, ws, { method: "DELETE" });
      setFiles((old) => old.filter((v) => v.id !== file.id));
      setDraft((old) => removeImageReference(old, file.id));
      if (files.length === 1) setPreparation("");
    } catch (e) {
      setError(errorText(e));
      throw e;
    }
  }
  async function upload(
    list: File[],
    uploaded: (file: Attachment, index: number) => void,
  ) {
    if (orcaRecipient) return;
    await run("upload", async () => {
      const p = await api<{ id: string; session_id: string }>(
        base + "/prepare",
        ws,
        jsonBody({
          id: preparation || newRequestID(),
          agent_id: receiver,
          project_id: activeProject || null,
        }),
      );
      setPreparation(p.id);
      await attachmentUploads.start(list, p.session_id, (saved, index) => {
        setFiles((old) => [...old, { ...saved, owned: true }]);
        uploaded(saved, index);
      });
    });
  }
  const turns = [
    ...(page?.turns || []),
    ...acceptedTurns.filter((t) => !page?.turns.some((row) => row.id === t.id)),
  ];
  turnLinks.current = turns;
  const active = turns.filter((t) => !ended.has(t.state));
  const working =
    !readError &&
    (chatWorking(active.map((t) => t.state)) ||
      goals.some((goal) => goal.running));
  const topics = messages.filter(
    (m) => m.role === "user" && m.topic_id === m.id,
  );
  const waiting =
    checkingCache ||
    ["migrating", "restoring"].includes(page?.phase || "") ||
    !page?.issue_id;
  const controlsLocked = !!files.length || !!busy || !!composer.attempt;
  useImperativeHandle(selectMember, () => (id: string) => {
    if (files.length) {
      ctx.notify(translate("附件已绑定接收者，请先移除附件再切换成员。"));
      return false;
    }
    if (controlsLocked || goalBusy || goalMode || !memberKeys.includes(id)) return false;
    setRecipient(id);
    setPreparation("");
    draftInput.current?.focus();
    return true;
  });
  return (
    <section className="chat-main issue-group-room" data-chat-room={group.id}>
      <header className={`chat-header ${working ? "is-working" : ""}`}>
        <button
          className="mobile-chat-back"
          aria-label={translate("返回聊天列表")}
          onClick={() => ctx.go("/chat")}
        >
          <Icon name="back" />
        </button>
        <Avatar icon="users" color="teal" />
        <div className="chat-title">
          <h2>
            <span className="chat-heading-label">{group.title}</span>
            {working && <WorkStatus />}
          </h2>
          <p>
            {memberKeys.length} {translate("位成员 · 队长：")}
            {groupAgents.find((a) => a.id === group.captain_id)?.name ||
              translate("群队长")}
          </p>
        </div>
        <div className="header-actions">
          {onFiles && (
            <IconButton
              className="files-open-button"
              icon="folder"
              title={translate("浏览运行时文件")}
              onClick={onFiles}
            />
          )}
          {onDesktop && (
            <IconButton
              icon="runtime"
              title={translate("远程桌面")}
              className="vnc-open-button"
              disabled={!desktopAvailable}
              onClick={onDesktop}
            />
          )}
          <details className="group-record-menu">
            <summary aria-label={translate("群记录与记忆")}>
              <Icon name="book" size={18} />
              <span>{translate("群记录")}</span>
              <Icon name="down" size={12} />
            </summary>
            <div
              className="group-record-popover"
              onClick={(e) => {
                if ((e.target as HTMLElement).closest("button"))
                  e.currentTarget.closest("details")!.open = false;
              }}
            >
              <button
                disabled={!page?.issue_id}
                onClick={() => page?.issue_id && onIssue(page.issue_id)}
              >
                <Icon name="file" size={16} />
                <span>
                  {translate("查看群讨论记录")}
                  <small>
                    {page?.identifier ||
                      group.issue_identifier ||
                      translate("正在准备记录…")}
                  </small>
                </span>
              </button>
              <button
                disabled={!page?.issue_id}
                onClick={() => {
                  setMemoryText(page?.memory?.pinned || "");
                  setMemoryRevision(page?.memory?.revision || 0);
                  setMemoryOpen(true);
                }}
              >
                <Icon name="book" size={16} />
                {translate("群记忆")}
              </button>
              <button
                disabled={!!busy}
                onClick={() =>
                  void run("sync", async () => {
                    await api(base + "/sync", ws, jsonBody({}));
                    await refresh();
                  })
                }
              >
                <Icon name="refresh" size={16} />
                {translate("同步聊天记录")}
              </button>
              {onAutomations && (
                <button onClick={onAutomations}>
                  <Icon name="zap" size={16} />
                  {translate("群自动化")}
                </button>
              )}
              {onResources && (
                <button onClick={onResources}>
                  <Icon name="folder" size={16} />
                  {translate("群资源设置")}
                </button>
              )}
              <button onClick={onSettings}>
                <Icon name="settings" size={16} />
                {translate("编辑群设置")}
              </button>
            </div>
          </details>
          <IconButton
            icon="users"
            title={translate("群信息")}
            aria-pressed={!!infoOpen}
            onClick={onInfo || onSettings}
          />
          <IconButton
            icon="more"
            title={translate("会话更多操作")}
            onClick={onMenu}
          />
        </div>
      </header>
      <AttachmentUploadProgress upload={attachmentUploads} />
      {(error || readError) && (
        <div className="connection-banner" role="alert">
          {error || readError}
          <button onClick={() => void refresh()}>
            {translate("重试读取")}
          </button>
        </div>
      )}
      {page?.error && (
        <div className="connection-banner" role="alert">
          {page.error}
        </div>
      )}
      {page?.backend === "legacy" ? (
        <div className="issue-room-migration" style={{overflow:"auto"}}>
          <h3>{translate("启用 Issue 群记录")}</h3>
          <p>
            {translate(
              "旧记录仍保留在原生会话中。启用后会完整迁入一个工作区 Issue，之后各成员共用同一份群历史。记录按该 Issue 的权限可见。",
            )}
          </p>
          <Button
            primary
            disabled={!!busy}
            onClick={() =>
              void run("enable", async () => {
                await api(
                  base + "/enable",
                  ws,
                  jsonBody({ publish_legacy: true }),
                );
                await refresh();
                void onRefresh();
              })
            }
          >
            {translate("迁入旧记录并启用群聊")}
          </Button>
        </div>
      ) : (
        <>
          <ChatHistoryFrame
            scrollRef={scroll}
            following={autoScroll}
            messageIds={shownMessages.map(m => m.id)}
            points={shownMessages.filter((m) => m.role === "user")}
          >
            <div
              className="messages"
              ref={scroll}
              onScroll={() => {
                const el = scroll.current;
                if (el)
                  autoScroll.current =
                    el.scrollHeight - el.scrollTop - el.clientHeight < 120;
              }}
            >
              {more && (
                <button
                  className="load-more"
                  disabled={!!busy}
                  onClick={() =>
                    void run("more", async () => {
                      const el = scroll.current,
                        h = el?.scrollHeight || 0;
                      autoScroll.current = false;
                      const p = await api<Page>(
                        base + `/conversation?before=${more}&limit=50`,
                        ws,
                      );
                      setMessages((old) => merge(old, p.messages));
                      setMore(p.next_before || null);
                      requestAnimationFrame(() => {
                        if (el) el.scrollTop += el.scrollHeight - h;
                      });
                    })
                  }
                >
                  {translate("加载更早消息")}
                </button>
              )}
              {!page && !readError && (
                <p role="status">{translate("正在读取群记录…")}</p>
              )}
              {catchingUp && (
                <p role="status">{translate("正在补齐离线期间的消息…")}</p>
              )}
              {page && waiting && !checkingCache && (
                <p role="status">
                  {page.phase === "migrating"
                    ? translate("正在将旧记录迁入 Issue，完成后可继续讨论…")
                    : translate("正在准备群 Issue，消息将永久保存于工作区。")}
                </p>
              )}
              {page && !messages.length && !waiting && (
                <div className="issue-room-empty">
                  <h3>{translate("开始群内讨论")}</h3>
                  <p>
                    {translate(
                      "每条消息指定一位成员，默认由队长回复；不同成员可同时工作。",
                    )}
                  </p>
                </div>
              )}
              {shownMessages.map((m, index) => {
                const turn = turns.find((t) => t.id === m.turn_id);
                const previous = shownMessages[index - 1];
                const quoteMessage = () => {
                  setQuote({
                    id: m.id,
                    speaker: m.speaker,
                    orca_bot_id: m.role === "assistant" && m.member_source === "orca" ? m.orca_bot_id : undefined,
                    content: m.content,
                    attachments: m.attachments,
                    automation_id: m.automation?.id,
                  });
                  setTopic(m.topic_id || m.id);
                  if (!controlsLocked && !goalMode && m.role === "assistant" && m.agent_id && memberKeys.includes(m.agent_id)) {
                    setRecipient(m.agent_id);
                    setPreparation("");
                  }
                  draftInput.current?.focus();
                };
                return (
                  <Fragment key={m.id}>
                    <MessageTime at={m.created_at} previous={previous?.created_at} />
                    <div
                      className={`message ${m.role === "user" ? "mine" : "assistant"}`}
                      key={m.id}
                      data-group-seq={m.seq}
                      data-message-id={m.id}
                    >
                      {m.role === "user" ? (
                        <Avatar name={ctx.user.name} />
                      ) : m.member_source === "orca" ? (
                        <GroupBotAvatar
                          onProfile={onBotProfile}
                          name={m.speaker}
                          bot={memberBots.find((bot) => bot.id === m.orca_bot_id)}
                          workspace={ws}
                        />
                      ) : (
                        <ContextUsageAvatar
                          ctx={ctx}
                          agentID={m.agent_id}
                          task={m.task_id}
                          size="small"
                          eager={
                            !!m.task_id &&
                            messages
                              .slice()
                              .reverse()
                              .find(
                                (row) =>
                                  row.agent_id === m.agent_id && row.task_id,
                              )?.id === m.id
                          }
                        />
                      )}
                      <div className="message-body">
                        {m.quoted_message && (
                          <div className="group-message-quote">
                            {m.quoted_message.unavailable ||
                            (m.quoted_message.automation_id &&
                              !page?.automation_access?.[
                                m.quoted_message.automation_id
                              ]) ? (
                              translate("引用消息已不可访问")
                            ) : (
                              <>
                                <strong>
                                  {translate("引用 ·")}
                                  {m.quoted_message.speaker}
                                </strong>
                                <span>
                                  {m.quoted_message.content ||
                                    translate("附件消息")}
                                </span>
                                {!!m.quoted_message.attachments?.length && (
                                  <small>
                                    {m.quoted_message.attachments
                                      .map((f) => f.filename)
                                      .join("、")}
                                  </small>
                                )}
                              </>
                            )}
                          </div>
                        )}
                        {m.role !== "user" && (
                          <div className="message-meta">
                            <span>
                              {m.automation
                                ? translate("自动化 · {0}", [m.speaker])
                                : m.speaker}
                            </span>
                            {m.member_source === "orca" && (
                              <span className="group-bot-label">Orca Bot</span>
                            )}
                          </div>
                        )}
                        {m.role === "assistant" && m.task_id ? (
                          <NativeChatReply
                            compactIssues
                            ctx={ctx}
                            onIssue={onIssue}
                            task={m.task_id}
                            liveRows={taskLogs[m.task_id]}
                            agent={m.agent_id}
                            pending={
                              turn?.task_id === m.task_id &&
                              !ended.has(turn.state)
                                ? {
                                    task_id: m.task_id,
                                    status: turn.state,
                                    supports_queue: true,
                                  }
                                : undefined
                            }
                            messages={[
                              {
                                id: m.id,
                                chat_session_id: m.source_session_id || "",
                                role: "assistant",
                                content: m.content,
                                created_at: m.created_at,
                                task_id: m.task_id,
                              },
                            ]}
                            renderText={(text) => (
                              <div className="bubble">{renderText(text)}<BubbleClock at={m.created_at} /></div>
                            )}
                          />
                        ) : (
                          <>
                            <div className="bubble">
                              <InlineAttachmentMessage
                                text={m.content}
                                files={m.attachments}
                                renderText={renderText}
                                renderAttachment={renderAttachment}
                              />
                              <BubbleClock at={m.created_at} />
                            </div>
                            {m.role === "assistant" && (
                              <RelatedIssues
                                compact
                                ids={issueReferences(m.content, 100)}
                                ctx={ctx}
                                onIssue={onIssue}
                              />
                            )}
                          </>
                        )}
                        {m.automation && (
                          <div className="automation-report-source">
                            <Icon name="zap" size={13} />
                            <span>{translate("自动化结果 · 独立保存")}</span>
                            {m.automation.issue_id && (
                              <button
                                onClick={() => onIssue(m.automation!.issue_id!)}
                              >
                                {translate("查看报告 Issue")}
                              </button>
                            )}
                            <button
                              onClick={() =>
                                ctx.go(
                                  `/workspace/automations?automation=${m.automation!.id}`,
                                )
                              }
                            >
                              {translate("查看自动化")}
                            </button>
                          </div>
                        )}
                        {m.attachments
                          ?.filter(
                            (f) =>
                              m.role === "assistant" ||
                              !f.content_type.startsWith("image/") ||
                              !inlineImageIDs(m.content).has(f.id),
                          )
                          .map((f) => (
                            <div key={f.id}>{renderAttachment(f)}</div>
                          ))}
                        {m.failure_reason && (
                          <p className="inline-error" role="alert">
                            {m.failure_reason}
                          </p>
                        )}
                        <MessageOptions
                          text={m.content}
                          groupSpeaker={m.speaker}
                          quote={
                            group.status !== "archived" && validated && !busy
                              ? quoteMessage
                              : undefined
                          }
                        />
                        <details className="group-message-details">
                          <summary
                            aria-label={translate("消息详情")}
                            title={translate("消息详情")}
                          >
                            <Icon name="info" size={13} />
                          </summary>
                          <div className="group-message-details-panel">
                            <time>{dateLabel(m.created_at, true)}</time>
                            <p>
                              {m.automation
                                ? translate(
                                    "自动化结果保存在本群，来源 Issue 独立，不追加到群记录。",
                                  )
                                : m.comment_id
                                  ? translate("聊天记录已保存")
                                  : translate("正在保存聊天记录…")}
                            </p>
                            {m.role === "user" && (
                              <p>
                                {translate("回应成员：")}
                                {ctx.agents.find((a) => a.id === m.agent_id)
                                  ?.name || translate("群成员")}
                              </p>
                            )}
                            {turn?.context && (
                              <p>
                                {turn.context.fresh_session
                                  ? translate("新建会话")
                                  : translate("复用会话")}
                                {turn.context.prompt_bytes !== undefined && (
                                  <>
                                    {" "}
                                    ·{" "}
                                    {translate("完整提示 {0} 字节", [
                                      turn.context.prompt_bytes,
                                    ])}
                                  </>
                                )}
                              </p>
                            )}
                            {turn?.context && (
                              <p>
                                {translate("本轮上下文：截至消息")}
                                {turn.context.through_seq} {translate("· 近期")}
                                {turn.context.recent}{" "}
                                {translate("条 · 相关历史")}{" "}
                                {turn.context.related}{" "}
                                {translate("条。群历史输入")}{" "}
                                {turn.context.bytes} /{" "}
                                {turn.context.budget_bytes}{" "}
                                {translate(
                                  "字节（不含系统提示、工具和回复）。",
                                )}
                              </p>
                            )}
                          </div>
                        </details>
                        {m.handoffs &&
                          (m.handoffs.can_resume ||
                            m.handoffs.can_stop ||
                            m.handoffs.stopped ||
                            m.handoffs.deliveries.length > 0 ||
                            m.handoffs.blocked.length > 0) && (
                            <div
                              className="group-handoff-status"
                              aria-live="polite"
                            >
                              {m.handoffs.stopped && <span>{translate("接力已停止")}</span>}
                              {m.handoffs.can_stop && m.turn_id && (
                                <button
                                  disabled={!validated || stoppingChain}
                                  onClick={() => void stopChain(m.turn_id!)}
                                >
                                  {translate("停止接力")}
                                </button>
                              )}
                              {m.handoffs.can_resume && (
                                <button
                                  disabled={!validated || !!busy}
                                  onClick={() =>
                                    void run("handoff", async () => {
                                      await api(
                                        base + `/messages/${m.id}/handoffs`,
                                        ws,
                                        jsonBody({}),
                                      );
                                      await refresh();
                                    })
                                  }
                                >
                                  {translate("继续执行这条转交")}
                                </button>
                              )}
                              {m.handoffs.deliveries.map((d) => (
                                <span key={d.id}>
                                  {translate("转交")}
                                  {d.name || translate("群成员")} ·{" "}
                                  {(
                                    {
                                      queued: translate("等待回复"),
                                      prepared: translate("准备回复"),
                                      sending: translate("正在交给成员"),
                                      running: translate("正在回复"),
                                      dispatched: translate("正在回复"),
                                      archiving_reply:
                                        translate("正在保存回复"),
                                      cancelling: translate("正在停止回复"),
                                      completed: translate("已回复"),
                                      failed: translate("转交失败"),
                                      cancelled: translate("已停止"),
                                      uncertain: translate("结果待核对"),
                                    } as Record<string, string>
                                  )[d.state] || translate("处理中")}
                                  {d.error && (
                                    <span className="inline-error">
                                      {" "}
                                      · {d.error}
                                    </span>
                                  )}
                                  {d.state === "failed" && !m.handoffs?.stopped && (
                                    <button
                                      disabled={!validated || !!busy}
                                      onClick={() =>
                                        void run("retry-handoff", async () => {
                                          await api(
                                            base + `/turns/${d.id}/retry`,
                                            ws,
                                            jsonBody({}),
                                          );
                                          await refresh();
                                        })
                                      }
                                    >
                                      {translate("重试")}
                                    </button>
                                  )}
                                  {!ended.has(d.state) && !m.handoffs?.stopped && (
                                    <button
                                      disabled={!validated || !!busy}
                                      onClick={() =>
                                        void run("cancel-handoff", async () => {
                                          await api(
                                            base + `/turns/${d.id}/cancel`,
                                            ws,
                                            jsonBody({}),
                                          );
                                          await refresh();
                                        })
                                      }
                                    >
                                      {translate("停止")}
                                    </button>
                                  )}
                                </span>
                              ))}
                              {m.handoffs.blocked.map((b) => (
                                <span key={b.agent_id}>
                                  {b.name} {translate("· 未转交：")}
                                  {b.reason}
                                </span>
                              ))}
                            </div>
                          )}
                        {m.role === "user" && turn && (
                          <>
                            <div className="group-turn-controls">
                              {!ended.has(turn.state) && (
                                <>
                                  <span>
                                    {(
                                      {
                                        saving: translate("正在保存…"),
                                        queued: translate("等待前面的回复完成"),
                                        prepared: translate("准备回复中"),
                                        sending: translate("正在交给成员"),
                                        running: translate("正在回复"),
                                        dispatched: translate("正在回复"),
                                        uncertain: translate("调用结果待核对"),
                                        archiving_reply:
                                          translate("正在保存回复"),
                                        cancelling: translate("正在停止回复"),
                                        editing: translate("撤回结果待核对"),
                                      } as Record<string, string>
                                    )[turn.state] || translate("正在回复")}
                                  </span>
                                  {[
                                    "saving",
                                    "queued",
                                    "prepared",
                                    "editing",
                                  ].includes(turn.state) &&
                                    (!turn.send_attempted ||
                                      turn.state === "queued" ||
                                      turn.state === "editing") &&
                                    !turn.handoff_entry && (
                                      <button
                                        disabled={
                                          !!busy ||
                                          !!draft.trim() ||
                                          !!files.length
                                        }
                                        title={translate(
                                          "移回输入框编辑；请先处理当前草稿",
                                        )}
                                        onClick={() =>
                                          void run("edit-queued", async () => {
                                            const restored =
                                              await api<QueueDraft>(
                                                base + `/turns/${turn.id}/edit`,
                                                ws,
                                                jsonBody({}),
                                              );
                                            await applyQueueDraft(restored);
                                          })
                                        }
                                      >
                                        {turn.state === "editing"
                                          ? translate("核对编辑")
                                          : translate("编辑")}
                                      </button>
                                    )}
                                  <button
                                    disabled={
                                      !validated ||
                                      !!busy ||
                                      turn.state === "editing"
                                    }
                                    onClick={() =>
                                      void run("cancel", async () => {
                                        await api(
                                          base + `/turns/${turn.id}/cancel`,
                                          ws,
                                          jsonBody({}),
                                        );
                                        await refresh();
                                      })
                                    }
                                  >
                                    {translate("停止")}
                                  </button>
                                </>
                              )}
                              {turn.state === "failed" && (
                                <button
                                  disabled={!validated || !!busy}
                                  onClick={() =>
                                    void run("retry", async () => {
                                      await api(
                                        base + `/turns/${turn.id}/retry`,
                                        ws,
                                        jsonBody({}),
                                      );
                                      await refresh();
                                    })
                                  }
                                >
                                  {translate("重试回复")}
                                </button>
                              )}
                              {turn.state === "cancelled" && (
                                <span>
                                  {turn.edited
                                    ? translate("已移回草稿")
                                    : translate("已停止")}
                                </span>
                              )}
                            </div>
                            {turn.error && (
                              <p className="inline-error">{turn.error}</p>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </Fragment>
                );
              })}
              {active
                .filter(
                  (t) =>
                    !messages.some(
                      (m) => m.role === "assistant" && m.turn_id === t.id,
                    ),
                )
                .map((t) => (
                  <div
                    className="message assistant"
                    key={"reply:" + t.id}
                    data-group-turn={t.id}
                    data-turn-state={t.state}
                  >
                    {t.member_source === "orca" ? (
                      <GroupBotAvatar
                        onProfile={onBotProfile}
                        name={t.agent_name || "Orca Bot"}
                        bot={memberBots.find((bot) => bot.id === t.orca_bot_id)}
                        workspace={ws}
                      />
                    ) : (
                      <ContextUsageAvatar
                        ctx={ctx}
                        agentID={t.agent_id}
                        task={t.task_id}
                        eager
                      />
                    )}
                    <div className="message-body">
                      <div className="message-meta">
                        <span>
                          {groupAgents.find((a) => a.id === t.agent_id)?.name ||
                            t.agent_name}
                        </span>
                        {t.member_source === "orca" && <span className="group-bot-label">Orca Bot</span>}
                      </div>
                      {t.member_source === "orca" &&
                      t.live_preview &&
                      t.state === "running" ? (
                        <div className="bubble">
                          {renderText(t.live_preview)}
                        </div>
                      ) : !t.task_id ? (
                        <p className="group-reply-waiting" role="status">
                          <Icon name="loader" size={14} />
                          {translate(
                            t.state === "queued"
                              ? "等待前面的回复完成"
                              : t.state === "uncertain"
                                ? "调用结果待核对"
                                : t.state === "cancelling"
                                  ? "正在停止回复"
                                  : "准备回复中",
                          )}
                        </p>
                      ) : (
                        <NativeChatReply
                          compactIssues
                          ctx={ctx}
                          onIssue={onIssue}
                          task={t.task_id}
                          liveRows={taskLogs[t.task_id!]}
                          agent={t.agent_id}
                          messages={[]}
                          pending={{
                            task_id: t.task_id,
                            status: t.state,
                            supports_queue: true,
                          }}
                          renderText={(text) => (
                            <div className="bubble">{renderText(text)}</div>
                          )}
                        />
                      )}
                      {t.handoff_entry && !t.cancel_requested && (
                        <div className="group-handoff-status">
                          <button
                            disabled={!validated || stoppingChain}
                            onClick={() => void stopChain(t.id)}
                          >
                            {translate("停止接力")}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              {goals
                .filter((goal) => goal.live_turn_id && !goal.cleared)
                .map((goal) => (
                  <div
                    className="message assistant"
                    key={goal.live_turn_id}
                    data-goal-turn={goal.live_turn_id}
                  >
                    <GroupBotAvatar
                      onProfile={onBotProfile}
                      name={goal.bot_name}
                      bot={memberBots.find(
                        (bot) => `orca:bot:${bot.id}` === goal.agent_id,
                      )}
                      workspace={ws}
                    />
                    <div className="message-body">
                      <div className="message-meta">
                        <span>{goal.bot_name}</span>
                        <span className="group-bot-label">Orca Bot</span>
                      </div>
                      {goal.live_preview && (
                        <div className="bubble">
                          {renderText(goal.live_preview)}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
            </div>
          </ChatHistoryFrame>
          {page?.draft_restores?.map((r) => (
            <div className="restore-notice" key={r.id}>
              <Icon name="edit" size={16} />
              <span>{translate("待发消息已移出队列，可恢复编辑")}</span>
              <Button
                disabled={
                  !!busy ||
                  (!appliedQueueDrafts.current.has(r.id) &&
                    (!!draft.trim() || !!files.length || !!quote))
                }
                onClick={() =>
                  void run("restore-queue", () => applyQueueDraft(r))
                }
              >
                {translate("恢复到输入框")}
              </Button>
            </div>
          ))}
          {composerHandle}
          {group.status === "archived" ? (
            <div className="composer-wrap">
              <p>{translate("群聊已归档，可在会话操作中取消归档。")}</p>
            </div>
          ) : (
            <div className="composer-wrap">
              <div className="group-composer-context">
                {!composer.attempt && <ForwardDraft append={text => {
                  setDraft(old => old ? old + "\n" + text : text);
                  draftInput.current?.focus();
                }} />}
                {quote && quotedBot ? (
                  <BotQuoteCard
                    bot={quotedBot}
                    speaker={quote.speaker || quotedBot.name}
                    text={quote.content || ""}
                    files={quote.attachments?.map((file) => file.filename)}
                    workspace={ws}
                    onSettings={onQuoteSettings}
                    onClear={() => setQuote(null)}
                  />
                ) : quote && (
                  <div className="group-draft-quote">
                    <div>
                      <strong>
                        {translate("引用 ·")}
                        {quote.speaker || translate("群消息")}
                      </strong>
                      <span>
                        {quote.unavailable ||
                        (quote.automation_id &&
                          !page?.automation_access?.[quote.automation_id])
                          ? translate("引用消息已不可访问，请取消引用")
                          : quote.content || translate("附件消息")}
                      </span>
                      {!!quote.attachments?.length && (
                        <small>
                          {quote.attachments.map((f) => f.filename).join("、")}
                        </small>
                      )}
                    </div>
                    <IconButton
                      icon="x"
                      title={translate("取消引用")}
                      onClick={() => setQuote(null)}
                    />
                  </div>
                )}
                {!!files.length && (
                  <div className="pending-files">
                    {files
                      .filter((f) => !inlineImageIDs(draft).has(f.id))
                      .map((f) => (
                        <div className="group-pending-file" key={f.id}>
                          <AttachmentCard
                            file={f}
                            ctx={ctx}
                            onOpen={() => setPreviewFile(f)}
                          />
                          <button
                            aria-label={translate("移除{0}", [f.filename])}
                            disabled={!validated || !!busy}
                            onClick={() => void removeFile(f).catch(() => {})}
                          >
                            ×
                          </button>
                        </div>
                      ))}
                  </div>
                )}
                {composer.error && (
                  <div className="connection-banner" role="alert">
                    {composer.error}
                  </div>
                )}
                {goals
                  .filter((goal) => !goal.cleared)
                  .map((goal) => (
                    <OrcaGoalBanner
                      key={goal.agent_id}
                      goal={goal}
                      title={`${goal.bot_name} · ${translate("会话目标")}`}
                      busy={goalBusy || !validated || waiting}
                      onChange={(change) =>
                        void requestGoal(goal.agent_id, change)
                      }
                      onEdit={() => startGoalDraft(goal.agent_id, goal.objective)}
                      onStop={
                        goal.running
                          ? () =>
                              void requestGoal(goal.agent_id, { kind: "stop" })
                          : undefined
                      }
                    />
                  ))}
                {pendingGoal && !goalBusy && (
                  <div className="unknown-send" role="alert">
                    <strong>
                      {translate("目标操作结果待确认，请同步状态后重试。")}
                    </strong>
                    <Button onClick={() => void refresh()}>
                      {translate("刷新核对")}
                    </Button>
                    <Button
                      disabled={!validated || waiting || !!busy}
                      onClick={async () => {
                        if (
                          await requestGoal(
                            pendingGoal.agent_id,
                            pendingGoal.change,
                            pendingGoal,
                          )
                        ) {
                          setDraft("");
                          setGoalModeFor("");
                        }
                      }}
                    >
                      {translate("重试原目标")}
                    </Button>
                  </div>
                )}
                {composer.attempt?.phase === "uncertain" && (
                  <div className="unknown-send" role="alert">
                    <strong>{translate("发送结果待确认")}</strong>
                    <span>{translate("请先核对历史，系统不会自动重发。")}</span>
                    <Button onClick={() => void refresh()}>
                      {translate("刷新核对")}
                    </Button>
                    <Button
                      disabled={!validated || waiting || !!busy}
                      onClick={() => void send(true)}
                    >
                      {translate("重试原消息")}
                    </Button>
                  </div>
                )}
              </div>
              <div className="composer">
                <div className="composer-toolbar">
                  <div className="composer-tools">
                    {(goalSupport === receiver || goalMode) && (
                      <button
                        type="button"
                        className="text-button group-goal-action"
                        aria-label={goalLabel}
                        title={goalLabel}
                        aria-pressed={goalMode}
                        disabled={goalBusy || controlsLocked}
                        onClick={() =>
                          goalMode
                            ? setGoalModeFor("")
                            : startGoalDraft(receiver)
                        }
                      >
                        <Target size={19} aria-hidden="true" />
                        <span>{goalLabel}</span>
                      </button>
                    )}
                    <details className="group-emoji-menu">
                      <summary
                        aria-label={translate("插入表情")}
                        title={translate("插入表情")}
                      >
                        <Icon name="smile" size={20} />
                      </summary>
                      <div className="group-emoji-grid">
                        {[
                          "😀",
                          "😊",
                          "👍",
                          "🎉",
                          "🙏",
                          "✅",
                          "🤔",
                          "❤️",
                          "🚀",
                          "👀",
                          "💡",
                          "👏",
                        ].map((emoji) => (
                          <button
                            key={emoji}
                            aria-label={translate("插入{0}", [emoji])}
                            onClick={(e) => {
                              draftInput.current?.insertText(emoji);
                              const menu = e.currentTarget.closest("details");
                              if (menu) menu.open = false;
                            }}
                          >
                            {emoji}
                          </button>
                        ))}
                      </div>
                    </details>
                    <button
                      className="icon-button"
                      title={translate("提及群成员")}
                      aria-label={translate("提及群成员")}
                      disabled={controlsLocked}
                      onClick={() => draftInput.current?.insertText(" @")}
                    >
                      <Icon name="at" />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      title={translate("加粗")}
                      aria-label={translate("加粗")}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => draftInput.current?.format("bold")}
                    >
                      <strong>B</strong>
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      title={translate("斜体")}
                      aria-label={translate("斜体")}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => draftInput.current?.format("italic")}
                    >
                      <em>I</em>
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      title={translate("项目列表")}
                      aria-label={translate("项目列表")}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() =>
                        draftInput.current?.format("insertUnorderedList")
                      }
                    >
                      <Icon name="list" size={18} />
                    </button>
                    <ComposerMore input={uploadRef} disabled={orcaRecipient} />
                  </div>
                  <details className="group-send-options">
                    <summary
                      aria-label={translate("发送选项")}
                      title={translate("发送选项：回应成员、项目和话题")}
                    >
                      <Icon name="at" size={15} />
                      <span>
                        {groupAgents.find((a) => a.id === receiver)?.name ||
                          translate("群队长")}
                      </span>
                      {activeProject && (
                        <span className="group-selected-project">
                          {ctx.projects.find((p) => p.id === activeProject)
                            ?.title || translate("项目")}
                        </span>
                      )}
                      <Icon name="down" size={12} />
                    </summary>
                    <div className="group-send-options-panel">
                      <h4>{translate("发送选项")}</h4>
                      <div className="issue-room-routing">
                        <label>
                          {translate("回应成员")}
                          <select
                            aria-label={translate("群消息接收者")}
                            disabled={controlsLocked}
                            value={receiver}
                            onChange={(e) => {
                              setRecipient(e.target.value);
                              setPreparation("");
                            }}
                          >
                            {memberKeys.map((id) => (
                              <option key={id} value={id}>
                                {groupAgents.find((a) => a.id === id)?.name ||
                                  translate("不可访问的成员")}
                                {isOrcaMemberKey(id) ? " · Orca Bot" : ""}
                                {id === group.captain_id
                                  ? translate("（队长）")
                                  : ""}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          {translate("项目")}
                          <select
                            aria-label={translate("本条消息的项目上下文")}
                            disabled={controlsLocked}
                            value={activeProject || WORKSPACE_PROJECT}
                            onChange={(e) => {
                              setProject(e.target.value);
                              setPreparation("");
                            }}
                          >
                            <option value={WORKSPACE_PROJECT}>
                              {translate("工作区上下文")}
                            </option>
                            {group.project_ids.map((id) => (
                              <option key={id} value={id}>
                                {ctx.projects.find((p) => p.id === id)?.title ||
                                  translate("项目")}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          {translate("话题")}
                          <select
                            aria-label={translate("消息话题")}
                            value={topic}
                            onChange={(e) => setTopic(e.target.value)}
                            disabled={!!busy}
                          >
                            <option value="">{translate("新话题")}</option>
                            {topics.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.content.slice(0, 24)}
                              </option>
                            ))}
                            {topic && !topics.some((m) => m.id === topic) && (
                              <option value={topic}>
                                {translate("继续当前话题")}
                              </option>
                            )}
                          </select>
                        </label>
                      </div>
                      <small>
                        {translate(
                          "普通消息由队长回复，输入 @成员 可指定本条回应。",
                        )}
                      </small>
                    </div>
                  </details>
                </div>
                <GroupRichEditor
                  ref={draftInput}
                  value={draft}
                  inputHistory={
                    validated && !composer.attempt && !attachmentUploads.running
                      ? {
                          scope: sendKey,
                          read: () =>
                            shownMessages
                              .filter(
                                (m) =>
                                  m.role === "user" &&
                                  m.comment_id &&
                                  !m.external &&
                                  !m.automation &&
                                  (!m.message_kind ||
                                    m.message_kind === "message"),
                              )
                              .map((m) => m.content),
                        }
                      : undefined
                  }
                  onRecall={setDraft}
                  completionContext={
                    validated && !orcaRecipient
                      ? {
                          scope: sendKey,
                          kind: "group",
                          id: group.id,
                          history: shownMessages.slice(-12).map((m) => ({
                            role: m.role,
                            content: m.content,
                          })),
                        }
                      : undefined
                  }
                  disabled={false}
                  placeholder={goalMode ? translate("输入目标") : undefined}
                  attachmentsLocked={
                    !!composer.attempt || waiting || orcaRecipient
                  }
                  onCompositionChange={(value) =>
                    composers.composition(sendKey, value)
                  }
                  mentionsLocked={controlsLocked || goalMode}
                  agents={groupAgents.filter((a) => memberKeys.includes(a.id))}
                  onChange={(value) => {
                    setDraft(value);
                    if (!files.length && !goalMode) {
                      try {
                        const id = mentionedRecipient(
                          value,
                          group,
                          groupAgents,
                          receiver,
                        );
                        if (id && id !== receiver) {
                          setRecipient(id);
                          setPreparation("");
                        }
                      } catch {}
                    }
                  }}
                  onMention={(id) => {
                    setRecipient(id);
                    setPreparation("");
                  }}
                  onSend={() => void send()}
                  files={files}
                  workspace={ws}
                  onRemove={removeFile}
                  onFiles={upload}
                />
                <div className="composer-footer" data-empty={!draft.trim() && !files.length && !sending}>
                  <span>{translate("Enter 发送 · Shift + Enter 换行")}</span>
                  <Button
                    primary
                    icon={sending ? "loader" : "send"}
                    title={translate("发送群消息")}
                    disabled={
                      !validated ||
                      !!composer.attempt ||
                      composer.composing ||
                      attachmentUploads.running ||
                      goalBusy ||
                      !!busy ||
                      waiting ||
                      (!draft.trim() && !files.length)
                    }
                    onClick={() => void send()}
                  >
                    {translate("发送")}
                  </Button>
                </div>
                <input
                  type="file"
                  hidden
                  multiple
                  ref={uploadRef}
                  onChange={(e) => {
                    const f = Array.from(e.target.files || []);
                    e.target.value = "";
                    draftInput.current?.insertFiles(f);
                  }}
                />
              </div>
            </div>
          )}
        </>
      )}
      {previewFile && (
        <FilePreview
          file={previewFile}
          gallery={files.some(f => f.id === previewFile.id) ? files : shownMessages.flatMap(m => m.attachments || [])}
          onNavigate={setPreviewFile}
          ctx={ctx}
          onClose={() => setPreviewFile(null)}
          renderMarkdown={renderText}
        />
      )}
      {memoryOpen && (
        <Modal
          title={translate("群记忆")}
          onClose={() => setMemoryOpen(false)}
          wide
        >
          <p>
            {translate(
              "关键结论会随每次调用提供给成员。共享记忆保存在服务端，记录可追溯到 Issue。",
            )}
          </p>
          <label className="field-label">
            {translate("手动保留的约定与结论")}
            <textarea
              aria-label={translate("共享群记忆")}
              rows={5}
              value={memoryText}
              onChange={(e) => setMemoryText(e.target.value)}
            />
          </label>
          <small>
            {new TextEncoder().encode(memoryText).length}{" "}
            {translate("/ 2400 字节")}
          </small>
          <Button
            primary
            disabled={
              !!busy || new TextEncoder().encode(memoryText).length > 2400
            }
            onClick={() =>
              void run("memory", async () => {
                await api(
                  base + "/memory",
                  ws,
                  jsonBody(
                    { content: memoryText, expected_revision: memoryRevision },
                    "PUT",
                  ),
                );
                await refresh();
                setMemoryOpen(false);
              })
            }
          >
            {translate("保存群记忆")}
          </Button>
          <Button
            disabled={!!busy}
            onClick={() =>
              void run("restore", async () => {
                await api(base + "/sync", ws, jsonBody({ full: true }));
                setMemoryOpen(false);
                await refresh();
              })
            }
          >
            {translate("从 Issue 核对完整记录")}
          </Button>
          {error && (
            <p className="inline-error" role="alert">
              {translate(error)}
              <button
                onClick={() => {
                  setMemoryText(page?.memory?.pinned || "");
                  setMemoryRevision(page?.memory?.revision || 0);
                  setError("");
                }}
              >
                {translate("重新载入群记忆")}
              </button>
            </p>
          )}
          <h3>{translate("较早讨论的增量摘录")}</h3>
          <p>
            {translate("已处理到消息")}
            {page?.memory?.through || 0}
            {translate("；摘录有限，核实细节时按来源查原文。")}
          </p>
          {page?.memory?.items.map((m, i) => (
            <blockquote key={m.seq + ":" + i}>
              <small>
                {translate("消息")}
                {m.seq} · {m.speaker}
              </small>
              <p>{m.excerpt}</p>
            </blockquote>
          ))}
        </Modal>
      )}
    </section>
  );
}
