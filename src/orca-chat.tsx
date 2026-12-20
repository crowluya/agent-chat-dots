import { Target } from "lucide-react";
import { BotQuoteCard } from "./orca-quote";
import { orcaReplyText, quoteText } from "./messenger.ts";
import { ForwardDraft, BubbleClock, MessageOptions, MessageTime } from "./chat-controls";
import { useResultTimeline, ResultSettings, useResultSources } from "./result-feed";
import { sessionIdentity } from "./browser-session";
import {
  unconfirmedOrcaSends,
  useOrcaOutbox,
  withOrcaSends,
  type OrcaSend,
} from "./orca-outbox";
import { storageKey } from "./bound-storage";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { api, ApiError, dateLabel, errorText, jsonBody } from "./api";
import { ReplyTyping } from "./chat-cards";
import { useChatSessionCache } from "./chat-cache-provider";
import { t } from "./i18n";
import type { AppContext } from "./live";
import { Button, Empty, IconButton } from "./ui";
import { OrcaBotCreate } from "./orca-bot-create";
import { OrcaComposer, type OrcaQueueAction } from "./orca-composer";
import {
  OrcaFiles,
  OrcaModelSettings,
  uploadOrcaFile,
} from "./orca-composer-controls";
import { OrcaGoalBanner } from "./orca-goal";
import { OrcaMarkdown } from "./orca-markdown";
import { GroupBotAvatar, OrcaAvatar, OrcaGroupAvatar } from "./orca-identity";
import {
  GroupBotPanel,
  type GroupBotView,
  OrcaBotSettings,
  OrcaGroupSettings,
  OrcaMembers,
} from "./orca-settings";
import {
  applyOrcaRoomFrame,
  isOrcaRoomSnapshot,
  MAX_ORCA_GOAL_LENGTH,
  orcaGoalCommand,
  matchesOrcaSearch,
  mergeOrcaMessages,
  mergePartialOrcaGroup,
  orcaPath,
  orcaRoute,
  orcaTarget,
  shouldAcceptOrcaSnapshot,
  type OrcaBot,
  type OrcaCatalog,
  type OrcaDraft,
  type OrcaFile,
  type OrcaGoalChange,
  type OrcaGoalState,
  type OrcaGroupDraft,
  type OrcaOptions,
  type OrcaQueuedDraft,
  type OrcaRoomSnapshot,
  type OrcaTarget,
} from "./orca-chat-model";

export {
  matchesOrcaSearch,
  orcaPath,
  orcaRoute,
  orcaTarget,
  type OrcaDraft,
  type OrcaRoomSnapshot,
  type OrcaTarget,
};

const orca = "/app/orca/";
const requestId = () =>
  Date.now() + "-" + crypto.randomUUID().replaceAll("-", "");
const hasDraft = (draft: OrcaDraft) =>
  Boolean(draft.text || draft.files?.length || draft.goalMode || draft.quote);
type EditLease = {
  messageId: string;
  editId: string;
  fingerprint: string;
  duration: number;
};
type EditHold = { status: string; leaseDurationMs?: number };

function tabDraft(key: string): OrcaDraft | undefined {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw === "") return { text: "" };
    const saved = JSON.parse(raw || "null");
    if (saved && typeof saved.text === "string") return saved;
  } catch {
    // IndexedDB-backed draft storage remains available.
  }
}

export function useOrcaChat(ctx: AppContext) {
  const workspace = ctx.workspace.id;
  const scope = JSON.stringify(ctx.management.client.context);
  const [state, setState] = useState<{
    scope: string;
    available?: boolean;
    catalog?: OrcaCatalog;
    nativeStreaming?: boolean;
    error?: string;
    accessError?: string;
    loading: boolean;
  }>();
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const setArchived = useCallback((id: string, archived: boolean) => {
    setState((old) => {
      if (old?.scope !== scope || !old.catalog) return old;
      return {
        ...old,
        catalog: {
          ...old.catalog,
          conversations: old.catalog.conversations.map((row) =>
            row.kind === "direct" && row.id === id ? { ...row, archived } : row,
          ),
        },
      };
    });
    refresh();
  }, [scope, refresh]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setState((old) =>
      old?.scope === scope
        ? { ...old, accessError: undefined, error: undefined, loading: true }
        : { scope, loading: true },
    );
    void (async () => {
      let enabled = false;
      let nativeStreaming = false;
      try {
        const access = await api<{
          available: boolean;
          nativeStreaming?: boolean;
        }>(orca + "access", workspace, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
        });
        enabled = access.available;
        nativeStreaming = !!access.nativeStreaming;
        if (signal.aborted) return;
        if (!enabled) {
          setState({ scope, available: false, loading: false });
          return;
        }
        setState((old) => ({
          scope,
          available: true,
          nativeStreaming,
          catalog: old?.scope === scope ? old.catalog : undefined,
          loading: !(old?.scope === scope && old.catalog),
        }));
        const catalog = await api<OrcaCatalog>(orca + "catalog", workspace, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        });
        if (!signal.aborted)
          setState({
            scope,
            available: true,
            catalog,
            nativeStreaming,
            loading: false,
          });
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && error.status === 403) {
          setState({ scope, available: false, loading: false });
        } else if (enabled) {
          setState((old) => ({
            scope,
            available: true,
            nativeStreaming,
            catalog: old?.scope === scope ? old.catalog : undefined,
            error: errorText(error),
            loading: false,
          }));
        } else {
          setState((old) => ({
            scope,
            available: old?.scope === scope ? old.available : undefined,
            nativeStreaming:
              old?.scope === scope ? old.nativeStreaming : undefined,
            catalog: old?.scope === scope ? old.catalog : undefined,
            accessError: errorText(error),
            loading: false,
          }));
        }
      }
    })();
    return () => controller.abort();
  }, [scope, workspace, revision]);
  const current = state?.scope === scope ? state : undefined;
  const catalog = current?.catalog;
  const requested = useRef("");
  useEffect(() => {
    if (!catalog) {
      requested.current = "";
      return;
    }
    const listed = new Set(catalog.conversations.map(orcaRoute));
    const missing = Object.keys(ctx.orcaUnread.rooms)
      .filter((room) => !listed.has(room))
      .sort();
    const signal = JSON.stringify([scope, missing]);
    if (missing.length && requested.current !== signal) refresh();
    requested.current = signal;
  }, [scope, catalog, ctx.orcaUnread.rooms, refresh]);
  return {
    available: current?.available,
    catalog,
    nativeStreaming: current?.nativeStreaming,
    error: current?.error,
    accessError: current?.accessError,
    loading: current ? current.loading : true,
    refresh,
    setArchived,
  };
}

export function OrcaNewChat({
  ctx,
  catalog,
  onCreated,
  onCancel,
}: {
  ctx: AppContext;
  catalog: OrcaCatalog;
  onCreated: (room: OrcaTarget) => void;
  onCancel: () => void;
}) {
  const [creatingBot, setCreatingBot] = useState(false);
  const [kind, setKind] = useState<OrcaTarget["kind"]>(
    catalog.worktrees.length && catalog.agents.length
      ? "direct"
      : catalog.bots.length
        ? "bot"
        : "direct",
  );
  const [groupName, setGroupName] = useState("");
  const [botIds, setBotIds] = useState<string[]>([]);
  const [botId, setBotId] = useState(catalog.bots[0]?.id ?? "");
  const [worktree, setWorktree] = useState(catalog.worktrees[0]?.key ?? "");
  const initialAgent = catalog.agents.includes("codex")
    ? "codex"
    : (catalog.agents[0] ?? "");
  const [agent, setAgent] = useState(initialAgent);
  const selectedTree = catalog.worktrees.find((tree) => tree.key === worktree);
  const selectedBot = catalog.bots.find((bot) => bot.id === botId);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const attempt = useRef({ key: "", requestId: "" });
  const ready =
    kind === "direct"
      ? worktree && agent
      : kind === "bot"
        ? botId
        : groupName.trim() && botIds.length >= 2;
  async function submit() {
    if (!ready || busy) return;
    const input =
      kind === "direct"
        ? { worktree, agent }
        : kind === "bot"
          ? { botId }
          : { name: groupName, botIds };
    const key = JSON.stringify([kind, input]);
    if (attempt.current.key !== key)
      attempt.current = {
        key,
        requestId: kind === "direct" ? requestId() : crypto.randomUUID(),
      };
    setBusy(true);
    setStatus("");
    try {
      const room = await api<OrcaTarget>(
        orca + kind,
        ctx.workspace.id,
        jsonBody({
          ...input,
          ...(kind === "direct"
            ? { requestId: attempt.current.requestId }
            : kind === "group"
              ? { messageId: attempt.current.requestId }
              : {}),
        }),
      );
      onCreated(room);
    } catch (error) {
      setStatus(errorText(error));
    } finally {
      setBusy(false);
    }
  }
  if (creatingBot && catalog.botAgents?.length)
    return (
      <OrcaBotCreate
        key={ctx.workspace.id}
        workspace={ctx.workspace.id}
        agents={catalog.botAgents}
        onCreated={onCreated}
        onCancel={() => setCreatingBot(false)}
      />
    );
  return (
    <div className="orca-new page-pad">
      <div className="orca-new-heading">
        <h2>{t("新建 Orca 会话")}</h2>
        {!!catalog.botAgents?.length && (
          <Button icon="plus" onClick={() => setCreatingBot(true)}>
            {t("创建 Bot")}
          </Button>
        )}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {!!catalog.bots.length && (
          <label>
            {t("会话类型")}
            <select
              value={kind}
              onChange={(event) =>
                setKind(event.target.value as OrcaTarget["kind"])
              }
              disabled={busy}
            >
              <option value="direct">{t("单聊")}</option>
              <option value="bot">{t("Bot 私聊")}</option>
              <option value="group">{t("Bot 群聊")}</option>
            </select>
          </label>
        )}
        <p className="orca-target-hint" role="status">
          {kind === "direct" && selectedTree && agent &&
            t("{0} 将在 {1} 中回复。", [
              agent,
              selectedTree.project + " / " + selectedTree.title,
            ])}
          {kind === "bot" && selectedBot &&
            t("只有 {0} 回复。", [selectedBot.name])}
          {kind === "group" && t("添加至少两个 Bot，回复对象由群设置决定。")}
        </p>
        {kind === "direct" ? (
          <>
            <label>
              {t("项目工作区")}
              <select
                value={worktree}
                onChange={(event) => setWorktree(event.target.value)}
                disabled={busy}
              >
                <option value="">{t("选择工作区")}</option>
                {catalog.worktrees.map((tree) => (
                  <option key={tree.key} value={tree.key}>
                    {tree.project} / {tree.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("智能体")}
              <select
                value={agent}
                onChange={(event) => setAgent(event.target.value)}
                disabled={busy}
              >
                {catalog.agents.map((entry) => (
                  <option key={entry}>{entry}</option>
                ))}
              </select>
            </label>
          </>
        ) : kind === "bot" ? (
          <label>
            {t("选择 Bot")}
            <select
              value={botId}
              onChange={(event) => setBotId(event.target.value)}
              disabled={busy}
            >
              {catalog.bots.map((bot) => (
                <option key={bot.id} value={bot.id}>
                  {bot.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <>
            <label>
              {t("群名称")}
              <input
                value={groupName}
                onChange={(event) => setGroupName(event.target.value)}
                maxLength={80}
                disabled={busy}
              />
            </label>
            <fieldset disabled={busy}>
              <legend>{t("选择至少两个 Bot")}</legend>
              {catalog.bots.map((bot) => (
                <label key={bot.id} className="orca-bot-choice">
                  <input
                    type="checkbox"
                    checked={botIds.includes(bot.id)}
                    onChange={(event) => {
                      setBotIds((current) =>
                        event.target.checked
                          ? [...current, bot.id]
                          : current.filter((id) => id !== bot.id),
                      );
                    }}
                  />
                  {bot.name}
                </label>
              ))}
            </fieldset>
          </>
        )}
        {status && <p role="alert">{status}</p>}
        <div className="header-actions">
          <Button onClick={onCancel} type="button">
            {t("取消")}
          </Button>
          <button
            className="button primary"
            disabled={!ready || busy}
            type="submit"
          >
            {kind === "bot"
              ? t(busy ? "正在打开…" : "打开私聊")
              : busy
                ? t("正在创建…")
                : t("创建")}
          </button>
        </div>
      </form>
    </div>
  );
}

export function OrcaRoom({
  ctx,
  target,
  generation,
  nativeStreaming,
  bots,
  archivedHint,
  onArchiveChanged,
  onRefresh,
  onBack,
}: {
  ctx: AppContext;
  target: OrcaTarget;
  generation?: string;
  nativeStreaming: boolean;
  bots: OrcaBot[];
  archivedHint?: boolean;
  onArchiveChanged: (archived: boolean) => void;
  onRefresh: () => void;
  onBack?: () => void;
}) {
  const cache = useChatSessionCache();
  const key = orcaRoute(target);
  const unread = ctx.orcaUnread.rooms[key];
  const markRead = ctx.orcaUnread.markRead;
  const workspace = ctx.workspace.id;
  const activeGeneration = generation || sessionIdentity()?.generation;
  const endpoint = orca + key;
  const draftKey = storageKey(ctx.management.client.context, "orca-draft", [
    activeGeneration,
    key,
  ]);
  const { entries: outbox, change: changeOutbox } = useOrcaOutbox(
    draftKey + ":outbox",
  );
  const [room, setRoom] = useState(() => cache.orcaRooms.get(key));
  const archived =
    target.kind === "direct" && Boolean(room?.archived ?? archivedHint);
  const [archivePending, setArchivePending] = useState(false);
  const [archiveError, setArchiveError] = useState("");
  const [draft, setDraft] = useState<OrcaDraft>(
    () => tabDraft(draftKey) || cache.orcaDrafts.get(key) || { text: "" },
  );
  const [issue, setIssue] = useState("");
  const [older, setOlder] = useState<{
    messages: OrcaRoomSnapshot["messages"];
    before?: string;
  }>();
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [sendIssue, setSendIssue] = useState("");
  const [busy, setBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [goalState, setGoalState] = useState<OrcaGoalState>();
  const resultRoom = target.kind === "group" ? "" : "orca/" + key;
  const timeline = useResultTimeline(ctx, resultRoom);
  useResultSources(
    (resultRoom ? room?.messages || [] : []).slice(-40)
      .filter(m => m.role === "assistant" && !m.streaming)
      .map(m => ({room: resultRoom, content: m.text, at: m.createdAt})),
    goalState?.goal ? resultRoom : undefined,
  );
  const [goalBusy, setGoalBusy] = useState(false);
  const [goalRefresh, refreshGoal] = useState(0);
  const goalRevision = room?.goalRevision;
  const goalOperationKey = draftKey + ":goal-operation";
  const [options, setOptions] = useState<OrcaOptions>();
  const [optionsBusy, setOptionsBusy] = useState(false);
  const [optionIssue, setOptionIssue] = useState("");
  const [edit, setEdit] = useState<EditLease>();
  const [editDraft, setEditDraft] = useState<OrcaDraft>({ text: "" });
  const [fileProgress, setFileProgress] = useState<{
    name: string;
    percent: number;
  }>();
  const upload = useRef<AbortController | undefined>(undefined);
  const draftRef = useRef(draft);
  const localPreviews = useRef(new Map<string, string>());
  const imageRequests = useRef(new Map<string, Promise<string>>());
  const previewAbort = useRef<AbortController>(undefined);
  const alive = useRef(true);
  const [botView, setBotView] = useState<GroupBotView>();
  const roomBot = (id: string) => {
    const member = target.kind === "group"
      ? room?.members?.find((entry) => entry.id === id)
      : target.kind === "bot" && room?.bot?.id === id ? room.bot : undefined;
    return member && { ...member, ...bots.find((bot) => bot.id === id) };
  };
  const currentBot = botView && roomBot(botView.id);
  const quotedBot = draft.quote && roomBot(draft.quote.botId);
  const [settings, setSettings] = useState<
    "roster" | "group" | "bot" | "model"
  >();
  const [checking, setChecking] = useState(!room);
  const [denied, setDenied] = useState(false);
  const [reload, setReload] = useState(0);
  const [view, setView] = useState(0);
  const live = useRef(false);
  const messages = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const positionedUnread = useRef(false);
  const readingUnread = useRef(false);
  const [unreadBoundary, setUnreadBoundary] = useState<string>();
  const [hasOffscreenUnread, setHasOffscreenUnread] = useState(false);
  const sending = useRef(false);
  const hasRoom = useRef(!!room);
  hasRoom.current = !!room;
  const update = useCallback(
    (next: OrcaDraft) => {
      draftRef.current = next;
      setDraft(next);
      // An immediate refresh can interrupt the asynchronous IndexedDB write.
      try {
        sessionStorage.setItem(
          draftKey,
          hasDraft(next) ? JSON.stringify(next) : "",
        );
      } catch {}
      if (hasDraft(next)) cache.orcaDrafts.set(key, next);
      else cache.orcaDrafts.delete(key);
    },
    [cache, draftKey, key],
  );
  useEffect(() => {
    alive.current = true;
    const previews = localPreviews.current;
    const requests = imageRequests.current;
    const previewController = new AbortController();
    previewAbort.current = previewController;
    return () => {
      previewController.abort();
      requests.clear();
      alive.current = false;
      upload.current?.abort();
      for (const url of previews.values()) URL.revokeObjectURL(url);
      previews.clear();
    };
  }, []);

  const hold = useCallback(
    (
      lease: Omit<EditLease, "duration">,
      action: "acquire" | "renew" | "release",
    ) =>
      api<EditHold>(
        endpoint + "/queue-hold",
        workspace,
        jsonBody({
          action,
          messageId: lease.messageId,
          editId: lease.editId,
          ...(action === "acquire" && { fingerprint: lease.fingerprint }),
        }),
      ),
    [endpoint, workspace],
  );

  useEffect(() => {
    if (archived && edit) {
      setEdit(undefined);
      setEditDraft({ text: "" });
    }
  }, [archived, edit]);
  useEffect(() => {
    if (!edit) return;
    let renewing = false;
    let closed = false;
    const timer = setInterval(
      async () => {
        if (renewing) return;
        renewing = true;
        try {
          const result = await hold(edit, "renew");
          if (!closed && result.status !== "held")
            setSendIssue(t("排队消息已更改或开始执行。"));
        } catch {
          if (!closed) setSendIssue(t("暂时无法续期编辑，请检查网络。"));
        } finally {
          renewing = false;
        }
      },
      Math.max(1000, Math.floor(edit.duration / 3)),
    );
    return () => {
      closed = true;
      clearInterval(timer);
      void hold(edit, "release").catch(() => {});
    };
  }, [edit, hold]);

  async function addFiles(files: File[]) {
    if (
      !files.length ||
      upload.current ||
      sending.current ||
      !room?.canAttach ||
      (edit && !room.queueImageEdit) ||
      draftRef.current.requestId ||
      draftRef.current.messageId
    )
      return;
    const current = edit ? editDraft : draftRef.current;
    const count = current.files?.length || 0;
    if (count + files.length > 20) {
      setSendIssue(t("一条消息最多添加 20 个附件。"));
      return;
    }
    const controller = new AbortController();
    upload.current = controller;
    setSendIssue("");
    try {
      for (const file of files) {
        const name = file.name || "clipboard.png";
        setFileProgress({ name, percent: 0 });
        const saved = await uploadOrcaFile(
          endpoint,
          workspace,
          file,
          (percent) => setFileProgress({ name, percent }),
          controller.signal,
        );
        if (controller.signal.aborted || !alive.current) return;
        if (saved.image)
          localPreviews.current.set(saved.id, URL.createObjectURL(file));
        if (edit)
          setEditDraft((current) => ({
            ...current,
            files: [...(current.files || []), saved],
          }));
        else
          update({
            ...draftRef.current,
            files: [...(draftRef.current.files || []), saved],
          });
      }
    } catch (error) {
      if (!controller.signal.aborted) setSendIssue(errorText(error));
    } finally {
      upload.current = undefined;
      if (alive.current) setFileProgress(undefined);
    }
  }

  const loadFile = useCallback(
    (id: string) => {
      const cached = localPreviews.current.get(id);
      if (cached) return Promise.resolve(cached);
      const requests = imageRequests.current;
      const pending = requests.get(id);
      if (pending) return pending;
      const request = api<{ mimeType: string; base64: string }>(
        endpoint + "/attach-preview",
        workspace,
        { ...jsonBody({ id }), signal: previewAbort.current?.signal },
      )
        .then(
          (result) => "data:" + result.mimeType + ";base64," + result.base64,
        )
        .catch((error) => {
          if (requests.get(id) === request) requests.delete(id);
          throw error;
        });
      requests.set(id, request);
      if (requests.size > 24) requests.delete(requests.keys().next().value!);
      return request;
    },
    [endpoint, workspace],
  );

  useEffect(() => {
    if (goalRevision === undefined || denied) return;
    const controller = new AbortController();
    let request: AbortController | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    function read() {
      request?.abort();
      clearTimeout(retry);
      request = new AbortController();
      const signal = AbortSignal.any([controller.signal, request.signal]);
      void api<OrcaGoalState>(endpoint + "/goal", workspace, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      }).then(
        (state) => {
          if (!signal.aborted) setGoalState(state);
        },
        (error) => {
          if (signal.aborted) return;
          if (
            error instanceof ApiError &&
            [401, 403, 404, 409].includes(error.status)
          ) {
            setGoalState(undefined);
            return;
          }
          retry = setTimeout(read, 4500);
        },
      );
    }
    read();
    document.addEventListener("visibilitychange", readWhenVisible);
    function readWhenVisible() {
      if (document.visibilityState === "visible") read();
    }
    return () => {
      controller.abort();
      clearTimeout(retry);
      document.removeEventListener("visibilitychange", readWhenVisible);
    };
  }, [endpoint, workspace, goalRevision, denied, goalRefresh]);

  async function changeGoal(change: OrcaGoalChange, clearDraft = false) {
    if (denied || archived || archivePending || sending.current || edit) return;
    if (!goalState?.supported) {
      setSendIssue(t("当前 Orca 会话未开启目标模式。"));
      return;
    }
    if (
      change.kind === "set" &&
      (!change.objective || change.objective.length > MAX_ORCA_GOAL_LENGTH)
    ) {
      setSendIssue(t("目标须为 1 至 4000 个字符。"));
      return;
    }
    const signature = JSON.stringify(change);
    let operationId = requestId();
    try {
      const pending = JSON.parse(
        sessionStorage.getItem(goalOperationKey) || "null",
      );
      if (pending?.signature === signature && typeof pending.id === "string")
        operationId = pending.id;
      sessionStorage.setItem(
        goalOperationKey,
        JSON.stringify({ signature, id: operationId }),
      );
    } catch {}
    function forgetOperation() {
      try {
        const pending = JSON.parse(
          sessionStorage.getItem(goalOperationKey) || "null",
        );
        if (pending?.id === operationId)
          sessionStorage.removeItem(goalOperationKey);
      } catch {}
    }
    sending.current = true;
    setGoalBusy(true);
    setBusy(true);
    setSendIssue("");
    try {
      const result = await api<{ accepted: boolean }>(
        endpoint + "/goal",
        workspace,
        jsonBody({ requestId: operationId, change }),
      );
      if (!result.accepted)
        throw Error(t("目标操作结果待确认，请同步状态后重试。"));
      forgetOperation();
      if (alive.current && clearDraft) update({ text: "" });
      if (alive.current) {
        onRefresh();
        if (!live.current) setReload((old) => old + 1);
      }
    } catch (error) {
      if (error instanceof ApiError && !error.uncertain) forgetOperation();
      if (alive.current) setSendIssue(errorText(error));
    } finally {
      sending.current = false;
      if (alive.current) {
        refreshGoal((old) => old + 1);
        setGoalBusy(false);
        setBusy(false);
      }
    }
  }

  function editGoal(fromCommand = false) {
    if (!goalState?.goal) {
      setSendIssue(t("此会话还没有目标。"));
      return;
    }
    const current = draftRef.current;
    if (current.files?.length) {
      setSendIssue(t("请先移除附件，再设定目标。"));
      return;
    }
    if (
      current.quote ||
      (!fromCommand && current.text.trim() && current.text !== goalState.goal.objective)
    ) {
      setSendIssue(t("请先发送或清空草稿，再编辑目标。"));
      return;
    }
    update({ ...current, text: goalState.goal.objective, goalMode: true });
    setSendIssue("");
  }

  async function refreshOptions() {
    if (optionsBusy) return;
    setOptionsBusy(true);
    setOptionIssue("");
    try {
      setOptions(await api<OrcaOptions>(endpoint + "/options", workspace));
    } catch (error) {
      setOptionIssue(errorText(error));
    } finally {
      setOptionsBusy(false);
    }
  }

  async function setOption(key: "model" | "effort", value: string) {
    if (optionsBusy || sending.current) return;
    sending.current = true;
    setOptionsBusy(true);
    setBusy(true);
    setOptionIssue("");
    try {
      await api(
        endpoint + "/set-option",
        workspace,
        jsonBody({ requestId: requestId(), key, value }),
      );
      setOptions(await api<OrcaOptions>(endpoint + "/options", workspace));
    } catch (error) {
      setOptionIssue(errorText(error));
    } finally {
      setOptionsBusy(false);
      setBusy(false);
      sending.current = false;
    }
  }

  async function beginEdit(row: OrcaQueuedDraft) {
    if (!row.fingerprint || sending.current || upload.current || edit) return;
    sending.current = true;
    setBusy(true);
    setSendIssue("");
    const lease = {
      messageId: row.id,
      editId: crypto.randomUUID(),
      fingerprint: row.fingerprint,
    };
    try {
      const result = await hold(lease, "acquire");
      if (result.status !== "held")
        throw Error(t("排队消息已更改或开始执行。"));
      if (!alive.current) {
        void hold(lease, "release").catch(() => {});
        return;
      }
      setEditDraft({ text: row.text, files: row.files });
      setEdit({ ...lease, duration: result.leaseDurationMs || 15000 });
    } catch (error) {
      setSendIssue(errorText(error));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  async function saveEdit() {
    if (!edit || sending.current || upload.current || !hasDraft(editDraft))
      return;
    sending.current = true;
    setBusy(true);
    setSendIssue("");
    try {
      const result = await api<{ accepted: boolean }>(
        endpoint + "/queue-edit",
        workspace,
        jsonBody({
          requestId: requestId(),
          messageId: edit.messageId,
          fingerprint: edit.fingerprint,
          text: editDraft.text,
          ...(room?.queueImageEdit && {
            attachmentIds: (editDraft.files || []).map((file) => file.id),
          }),
        }),
      );
      if (!result.accepted) throw Error(t("排队消息已更改或开始执行。"));
      setEdit(undefined);
      setEditDraft({ text: "" });
      setReload((old) => old + 1);
    } catch (error) {
      setSendIssue(errorText(error));
    } finally {
      sending.current = false;
      setBusy(false);
      if (!live.current) setReload((old) => old + 1);
    }
  }

  useEffect(() => {
    const changed = () => setView((old) => old + 1);
    document.addEventListener("visibilitychange", changed);
    window.addEventListener("online", changed);
    return () => {
      document.removeEventListener("visibilitychange", changed);
      window.removeEventListener("online", changed);
    };
  }, []);
  useEffect(() => {
    if (document.hidden) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sseReconnect: ReturnType<typeof setTimeout> | undefined;
    let source: EventSource | undefined;
    let syncing = false;
    let requestSeq = 0;
    let frame: OrcaRoomSnapshot | undefined;
    live.current = false;
    const { signal } = controller;
    const show = (latest: OrcaRoomSnapshot, from: "sse" | "get") => {
      if (signal.aborted || !isOrcaRoomSnapshot(latest)) return false;
      setRoom((current) => {
        if (!shouldAcceptOrcaSnapshot(current, latest, from)) {
          if (
            current &&
            latest.goalRevision !== undefined &&
            latest.goalRevision !== current.goalRevision
          )
            return { ...current, goalRevision: latest.goalRevision };
          return current;
        }
        const next =
          latest.partial && current
            ? {
                ...latest,
                messages: mergePartialOrcaGroup(
                  current.messages,
                  latest.messages,
                ),
              }
            : latest;
        if (!latest.partial)
          cache.orcaRooms.set(key, { ...next, thinking: undefined });
        return next;
      });
      setDenied(false);
      setIssue("");
      setChecking(false);
      return true;
    };
    async function sync() {
      timer = undefined;
      if (signal.aborted || live.current || syncing) return;
      syncing = true;
      const mySeq = ++requestSeq;
      let interval = 4500;
      try {
        const latest = await api<OrcaRoomSnapshot>(endpoint, workspace, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
        });
        if (signal.aborted || live.current || mySeq !== requestSeq) return;
        if (!show(latest, "get")) {
          setIssue(t("Orca 返回的数据异常，请刷新后重试。"));
          setChecking(false);
        } else {
          if (latest.working || sending.current) interval = 850;
          if (
            nativeStreaming &&
            activeGeneration &&
            source?.readyState === EventSource.CLOSED &&
            !sseReconnect
          ) {
            sseReconnect = setTimeout(() => {
              sseReconnect = undefined;
              if (!signal.aborted && !live.current) setReload((old) => old + 1);
            }, 15000);
          }
        }
      } catch (error) {
        if (signal.aborted || live.current || mySeq !== requestSeq) return;
        if (
          error instanceof ApiError &&
          [401, 403, 404].includes(error.status)
        ) {
          source?.close();
          cache.orcaRooms.delete(key);
          update({ text: "" });
          changeOutbox(() => []);
          setRoom(undefined);
          setOlder(undefined);
          setDenied(true);
          setChecking(false);
          return;
        }
        if (error instanceof ApiError && error.status === 409) {
          source?.close();
          setIssue(errorText(error));
          setChecking(false);
          return;
        }
        setIssue(errorText(error));
        setChecking(false);
      } finally {
        syncing = false;
      }
      if (!signal.aborted && !live.current && !timer)
        timer = setTimeout(() => void sync(), interval);
    }
    if (nativeStreaming && activeGeneration) {
      const query = new URLSearchParams({
        workspace_id: workspace,
        generation: activeGeneration,
        delta: "1",
      });
      source = new EventSource(endpoint + "/events?" + query);
      source.onmessage = (event) => {
        try {
          const latest = applyOrcaRoomFrame(frame, JSON.parse(event.data));
          if (signal.aborted) return;
          if (!latest) throw Error("invalid snapshot");
          frame = latest;
          live.current = true;
          requestSeq++;
          clearTimeout(timer);
          timer = undefined;
          clearTimeout(sseReconnect);
          sseReconnect = undefined;
          show(latest, "sse");
        } catch {
          frame = undefined;
          live.current = false;
          if (!timer) timer = setTimeout(() => void sync(), 0);
          setReload((old) => old + 1);
        }
      };
      source.onerror = () => {
        frame = undefined;
        live.current = false;
        if (!timer) timer = setTimeout(() => void sync(), 0);
      };
      timer = setTimeout(() => void sync(), hasRoom.current ? 1800 : 700);
    } else void sync();
    return () => {
      live.current = false;
      clearTimeout(timer);
      clearTimeout(sseReconnect);
      controller.abort();
      source?.close();
    };
  }, [
    cache,
    endpoint,
    key,
    workspace,
    activeGeneration,
    reload,
    view,
    nativeStreaming,
    update,
    changeOutbox,
  ]);
  const jumpUnread = useCallback(() => {
    const list = messages.current;
    if (!list?.clientHeight || !unread?.ids.length) return false;
    const rows = new Map(
      Array.from(list.querySelectorAll<HTMLElement>("[data-orca-message-id]"))
        .map((row) => [row.dataset.orcaMessageId, row]),
    );
    const first = unread.ids.find((id) => rows.has(id));
    if (!first) return false;
    const row = rows.get(first)!;
    list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - 34;
    following.current = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
    setUnreadBoundary(first);
    return true;
  }, [unread]);

  useLayoutEffect(() => {
    const list = messages.current;
    if (!list?.clientHeight) return;
    if (unread && room && !room.partial && !positionedUnread.current) {
      if (!unread.ids.length) positionedUnread.current = true;
      else if (jumpUnread()) {
        positionedUnread.current = true;
        return;
      }
    }
    if (following.current) list.scrollTop = list.scrollHeight;
  }, [room, outbox, unread, jumpUnread, view]);

  useEffect(() => {
    const list = messages.current;
    if (!list || !room || room.partial || !unread?.ids.length || denied) return;
    const ids = new Set(unread.ids);
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = (delay = 110) => {
      clearTimeout(timer);
      if (!disposed) timer = setTimeout(check, delay);
    };
    const check = async () => {
      if (document.hidden || !list.clientHeight || !list.isConnected) return;
      if (readingUnread.current) {
        schedule(180);
        return;
      }
      const viewport = list.getBoundingClientRect();
      const visible = window.visualViewport;
      const visibleTop = visible?.offsetTop ?? 0;
      const top = Math.max(visibleTop, viewport.top);
      const bottom = Math.min(visibleTop + (visible?.height ?? window.innerHeight), viewport.bottom);
      const read = [];
      for (const row of list.querySelectorAll<HTMLElement>("[data-orca-message-id]")) {
        const id = row.dataset.orcaMessageId;
        if (!id || !ids.has(id)) continue;
        const rect = row.getBoundingClientRect();
        const exposed = Math.min(bottom, rect.bottom) - Math.max(top, rect.top);
        if (rect.height > 0 && exposed >= Math.min(24, rect.height / 2)) read.push(id);
      }
      setHasOffscreenUnread(read.length < ids.size);
      if (!read.length || document.querySelector("dialog[open]")) return;
      readingUnread.current = true;
      try {
        await markRead({ kind: target.kind, id: target.id }, read);
        for (const id of read) ids.delete(id);
      } catch {
        schedule(2400);
      } finally {
        readingUnread.current = false;
      }
    };
    const changed = () => schedule();
    list.addEventListener("scroll", changed, { passive: true });
    document.addEventListener("visibilitychange", changed);
    document.addEventListener("focusin", changed);
    window.addEventListener("online", changed);
    window.visualViewport?.addEventListener("resize", changed);
    const resize = new ResizeObserver(changed);
    resize.observe(list);
    schedule();
    return () => {
      disposed = true;
      clearTimeout(timer);
      list.removeEventListener("scroll", changed);
      document.removeEventListener("visibilitychange", changed);
      document.removeEventListener("focusin", changed);
      window.removeEventListener("online", changed);
      window.visualViewport?.removeEventListener("resize", changed);
      resize.disconnect();
    };
  }, [room, older, unread, denied, markRead, target.kind, target.id, view]);

  useEffect(() => {
    changeOutbox((entries) => unconfirmedOrcaSends(entries, room));
  }, [changeOutbox, room]);

  useEffect(() => {
    if (
      (!draft.requestId && !draft.messageId) ||
      busy ||
      (!room?.messages.some(
        (message) =>
          message.role === "user" &&
          message.id ===
            (target.kind === "group"
              ? draft.messageId
              : "orca:" + draft.requestId),
      ) &&
        !room?.queued?.some((message) => message.id === draft.requestId))
    )
      return;
    update({ text: "" });
    setSendIssue("");
  }, [update, room, draft, busy, target.kind]);
  async function send(delivery: "queue" | "steer", retry?: OrcaSend) {
    const content = retry || draftRef.current;
    if (
      denied ||
      archived ||
      archivePending ||
      !room ||
      (!content.text.trim() && !content.files?.length) ||
      sending.current ||
      busy ||
      upload.current ||
      (target.kind === "group" && !room?.revision)
    )
      return;
    if (!retry && !content.quote && (content.goalMode || goalRevision !== undefined)) {
      const command = content.goalMode
        ? { kind: "set" as const, objective: content.text.trim() }
        : orcaGoalCommand(content.text);
      if (command) {
        if (!goalState?.supported) {
          setSendIssue(t("当前 Orca 会话未开启目标模式。"));
          return;
        }
        if (content.files?.length) {
          setSendIssue(t("请先移除附件，再设定目标。"));
          return;
        }
        if (command.kind === "compose") {
          update({ text: "", goalMode: true });
          setSendIssue("");
        } else if (command.kind === "edit") {
          editGoal(true);
        } else if (
          command.kind === "set" ||
          command.kind === "status" ||
          command.kind === "clear"
        ) {
          await changeGoal(command, true);
        }
        return;
      }
    }
    if (outbox.length >= 32 && !retry) {
      setSendIssue(t("有太多待确认的消息，请先同步或处理。"));
      return;
    }
    const text = content.quote
      ? orcaReplyText(content.text, content.quote, target.kind === "group" ? room.members || [] : undefined)
      : content.text;
    if (text === null) {
      setSendIssue(t("请重新选择成员"));
      return;
    }
    const keepId = retry
      ? retry.phase === "uncertain"
      : content.requestId || content.messageId;
    const attempt: OrcaDraft = keepId
      ? content
      : {
          text,
          files: content.files,
          ...(target.kind === "group"
            ? { messageId: crypto.randomUUID(), revision: room.revision }
            : {
                requestId: requestId(),
                ...(room.queueSupported && { delivery }),
              }),
        };
    const id = attempt.messageId || "orca:" + attempt.requestId;
    const outgoing: OrcaSend = { ...attempt, id, phase: "sending" };
    sending.current = true;
    changeOutbox((entries) => [
      ...entries.filter((row) => row.id !== id && row.id !== retry?.id),
      outgoing,
    ]);
    if (!retry) update({ text: "" });
    setSubmitting(true);
    setSendIssue("");
    following.current = true;
    try {
      const result = await api<{ accepted: boolean }>(
        endpoint + "/send",
        workspace,
        jsonBody({
          text: attempt.text,
          requestId: attempt.requestId,
          messageId: attempt.messageId,
          revision: attempt.revision,
          delivery: attempt.delivery,
          attachmentIds: attempt.files?.map((file) => file.id),
        }),
      );
      if (alive.current) {
        changeOutbox((entries) =>
          entries.map((row) =>
            row.id === id
              ? { ...row, phase: result.accepted ? "accepted" : "uncertain" }
              : row,
          ),
        );
        onRefresh();
      }
    } catch (error) {
      if (alive.current)
        changeOutbox((entries) =>
          entries.map((row) =>
            row.id === id
              ? {
                  ...row,
                  error: errorText(error),
                  phase:
                    error instanceof ApiError && !error.uncertain
                      ? "rejected"
                      : "uncertain",
                }
              : row,
          ),
        );
    } finally {
      sending.current = false;
      if (alive.current) {
        setSubmitting(false);
        if (!live.current) setReload((old) => old + 1);
      }
    }
  }
  async function manageQueue(
    action: OrcaQueueAction,
    messageId?: string,
    beforeMessageId?: string | null,
  ) {
    if (sending.current || !room?.queueSupported || edit) return;
    sending.current = true;
    setBusy(true);
    setSendIssue("");
    try {
      const result = await api<{ accepted: boolean }>(
        endpoint + "/" + action,
        workspace,
        jsonBody({ requestId: requestId(), messageId, beforeMessageId }),
      );
      if (!result.accepted && action === "queue-move")
        setSendIssue(t("队列顺序已改变，请重试。"));
      if (action === "queue-move" && result.accepted)
        setReload((old) => old + 1);
    } catch (error) {
      setSendIssue(errorText(error));
    } finally {
      sending.current = false;
      setBusy(false);
      if (!live.current) setReload((old) => old + 1);
    }
  }
  async function loadEarlier() {
    const before = older ? older.before : room?.before;
    if (!before || historyBusy) return;
    setHistoryBusy(true);
    setHistoryError("");
    following.current = false;
    try {
      const earlier = await api<OrcaRoomSnapshot>(
        endpoint + "?before=" + encodeURIComponent(before),
        workspace,
      );
      setOlder({
        messages: mergeOrcaMessages(earlier.messages, older?.messages),
        before: earlier.before,
      });
    } catch (error) {
      setHistoryError(errorText(error));
    } finally {
      setHistoryBusy(false);
    }
  }
  function refreshIdentity() {
    onRefresh();
    setReload((old) => old + 1);
  }

  async function saveMembers(draft: OrcaGroupDraft) {
    const result = await api<{ accepted: boolean }>(
      endpoint + "/members",
      workspace,
      jsonBody(draft),
    );
    if (!result.accepted) throw Error(t("Orca 返回的数据异常，请刷新后重试。"));
    refreshIdentity();
  }

  async function openMember(botId: string) {
    const target = await api<OrcaTarget>(
      orca + "bot",
      workspace,
      jsonBody({ botId }),
    );
    setSettings(undefined);
    onRefresh();
    ctx.go(orcaPath(target));
  }

  async function stop() {
    if (!room?.working || sending.current) return;
    sending.current = true;
    setBusy(true);
    setSendIssue("");
    try {
      await api(
        endpoint + "/stop",
        workspace,
        jsonBody({ requestId: requestId(), stopToken: room.stopToken }),
      );
    } catch (error) {
      setSendIssue(errorText(error));
    } finally {
      sending.current = false;
      setBusy(false);
      if (!live.current) setReload((old) => old + 1);
    }
  }

  async function changeArchive() {
    if (target.kind !== "direct" || !room || archivePending) return;
    setArchiveError("");
    setArchivePending(true);
    try {
      const result = await api<{ archived: boolean }>(
        endpoint + "/archive",
        workspace,
        jsonBody({ archived: !archived }),
      );
      if (!alive.current) return;
      setRoom((current) => current && { ...current, archived: result.archived });
      const saved = cache.orcaRooms.get(key);
      if (saved) cache.orcaRooms.set(key, { ...saved, archived: result.archived });
      onArchiveChanged(result.archived);
      setReload((value) => value + 1);
    } catch (error) {
      if (alive.current) setArchiveError(errorText(error));
    } finally {
      if (alive.current) setArchivePending(false);
    }
  }

  if (denied)
    return (
      <Empty icon="lock" title={t("会话不存在或无权访问")}>
        <div className="header-actions">
          {onBack && <Button onClick={onBack}>{t("返回会话列表")}</Button>}
          <Button
            primary
            onClick={() => {
              setDenied(false);
              setChecking(true);
              setReload((old) => old + 1);
              onRefresh();
            }}
          >
            {t("重试")}
          </Button>
        </div>
      </Empty>
    );
  const confirmed = mergeOrcaMessages(older?.messages, room?.messages);
  const visible = withOrcaSends(confirmed, unconfirmedOrcaSends(outbox, room));
  const gallery = visible.flatMap(entry => entry.files || []).filter(file => file.image && !file.localOnly);
  const writable = room && !archived && !archivePending && !edit && !submitting && !draft.requestId && !draft.messageId;
  const goalLabel = t(draft.goalMode ? "退出目标模式" : "按目标推进工作");
  return (
    <div className="chat-layout">
      <section className="chat-main orca-room" aria-label="Orca">
        <header className="chat-header">
          {onBack && (
            <IconButton
              className="mobile-chat-back"
              icon="back"
              title={t("返回会话列表")}
              onClick={onBack}
            />
          )}
          {target.kind === "group" ? (
            <OrcaGroupAvatar
              members={room?.members}
              name={room?.title || "Orca"}
              workspace={workspace}
            />
          ) : (
            <OrcaAvatar
              name={room?.title || "Orca"}
              bot={room?.bot}
              workspace={workspace}
            />
          )}
          <div className="orca-header-title">
            <h2>{room?.title || "Orca"}</h2>
            <p>
              Orca ·{" "}
              {t(
                target.kind === "group"
                  ? "Bot 群聊"
                  : target.kind === "bot"
                    ? "Bot 私聊"
                    : "单聊",
              )}
              {room?.working ? " · " + t("运行中") : ""}
            </p>
          </div>
          <div className="header-actions">
            {target.kind === "direct" && room && !archived && (
              <Button
                icon="archive"
                title={t("归档会话")}
                disabled={
                  archivePending || busy || submitting || !!edit || !!fileProgress
                }
                onClick={() => void changeArchive()}
              >
                <span>{t("归档会话")}</span>
              </Button>
            )}
            {target.kind === "group" && room?.revision !== undefined && (
              <>
                <Button
                  icon="users"
                  title={t("群成员")}
                  onClick={() => setSettings("roster")}
                >
                  <span>{t("群成员")}</span>
                </Button>
                <Button
                  icon="settings"
                  title={t("群聊 Bot 管理")}
                  onClick={() => setSettings("group")}
                >
                  <span>{t("群聊 Bot 管理")}</span>
                </Button>
              </>
            )}
            {room?.canManageBot && (
              <Button
                icon="settings"
                title={t("Bot 设置")}
                onClick={() => setSettings("bot")}
              >
                <span>{t("Bot 设置")}</span>
              </Button>
            )}
            <Button
              icon="refresh"
              title={t("同步")}
              onClick={() => {
                setReload((old) => old + 1);
                if (target.kind === "direct") onRefresh();
              }}
            >
              <span>{t("同步")}</span>
            </Button>
          </div>
          {resultRoom && <ResultSettings ctx={ctx} room={resultRoom} />}
      </header>
        {archiveError && (
          <p className="inline-error orca-status" role="alert">{archiveError}</p>
        )}
        {settings === "roster" && room && (
          <OrcaMembers
            room={room}
            workspace={workspace}
            onOpen={openMember}
            bots={bots}
            onProfile={(id) => setBotView({ id, edit: true })}
            onClose={() => setSettings(undefined)}
          />
        )}
        {currentBot && (
          <GroupBotPanel
            key={target.id + ":" + currentBot.id}
            groupContext={target.kind === "group" ? { kind: "orca", id: target.id } : undefined}
            bot={currentBot}
            quick={botView?.quick}
            workspace={workspace}
            edit={botView?.edit}
            onOpen={openMember}
            onSaved={refreshIdentity}
            onClose={() => setBotView(undefined)}
          />
        )}
        {settings === "group" && room && (
          <OrcaGroupSettings
            room={room}
            bots={bots}
            workspace={workspace}
            save={saveMembers}
            onClose={() => setSettings(undefined)}
          />
        )}
        {settings === "bot" && room?.canManageBot && (
          <OrcaBotSettings
            endpoint={endpoint}
            workspace={workspace}
            onSaved={refreshIdentity}
            onClose={() => setSettings(undefined)}
          />
        )}
        {settings === "model" && !archived && (
          <OrcaModelSettings
            options={options}
            loading={optionsBusy}
            disabled={busy}
            issue={optionIssue}
            onClose={() => setSettings(undefined)}
            onChange={(key, value) => void setOption(key, value)}
          />
        )}
        <div
          className="messages"
          ref={messages}
          onScroll={(event) => {
            const node = event.currentTarget;
            following.current =
              node.scrollHeight - node.scrollTop - node.clientHeight < 80;
          }}
        >
          {(checking || room?.partial) && !visible.length && (
            <p className="orca-status" role="status">
              {t("正在读取聊天记录…")}
            </p>
          )}
          {issue && !visible.length && !checking ? (
            <Empty icon="alert" title={t("聊天记录读取失败")} subtitle={issue}>
              <div className="header-actions">
                {onBack && (
                  <Button onClick={onBack}>{t("返回会话列表")}</Button>
                )}
                <Button
                  primary
                  onClick={() => {
                    setIssue("");
                    setChecking(true);
                    setReload((old) => old + 1);
                  }}
                >
                  {t("重试")}
                </Button>
              </div>
            </Empty>
          ) : (
            <>
              {issue && (
                <div className="orca-banner" role="alert">
                  <span>{issue}</span>
                  <Button
                    onClick={() => {
                      setIssue("");
                      setReload((old) => old + 1);
                    }}
                  >
                    {t("重试")}
                  </Button>
                </div>
              )}
              {(older ? older.before : room?.before) && (
                <Button
                  onClick={() => void loadEarlier()}
                  disabled={historyBusy}
                >
                  {t("加载更早消息")}
                </Button>
              )}
              {historyError && <p role="alert">{historyError}</p>}
              {!checking &&
                !issue &&
                room &&
                !room.partial &&
                !room.thinking?.length &&
                !visible.length && (
                  <p className="orca-empty" role="status">
                    {t("暂无聊天记录，发送消息开始对话。")}
                  </p>
                )}
              {timeline(visible, entry => entry.createdAt, (entry, index) => (
                <Fragment key={entry.id}>
                  <MessageTime at={entry.createdAt} previous={visible[index-1]?.createdAt} />
                  {entry.id === unreadBoundary && (
                    <div className="orca-unread-line" role="separator" aria-label={t("未读消息")}>
                      <span>{t("未读消息")}</span>
                    </div>
                  )}
                  <div
                    className={`orca-message-row is-${entry.role}`}
                    data-orca-message-id={entry.role === "assistant" ? entry.id : undefined}
                  >
                    {target.kind === "group" && entry.role === "assistant" ? (
                      <GroupBotAvatar
                        name={entry.author}
                        workspace={workspace}
                        bot={room?.members?.find((bot) => bot.id === entry.botId)}
                        onProfile={(id) => setBotView({ id })}
                      />
                    ) : (
                      <OrcaAvatar
                        name={entry.role === "user" ? ctx.user.name || t("你") : entry.author}
                        workspace={workspace}
                        image={entry.role === "user" ? ctx.user.avatar_url : undefined}
                        bot={entry.role === "assistant" ? room?.bot : undefined}
                      />
                    )}
                    <article
                      className={`orca-message orca-${entry.role}`}
                      data-streaming={entry.streaming || undefined}
                    >
                      <small className="orca-message-meta" hidden={target.kind !== "group"}>
                        <span>{entry.role === "user" ? t("你") : entry.author}</span>
                        {entry.createdAt && (
                          <time dateTime={entry.createdAt}>{dateLabel(entry.createdAt, true)}</time>
                        )}
                      </small>
                      <OrcaMarkdown text={entry.text} />
                      <OrcaFiles
                        files={entry.files}
                        gallery={gallery}
                        load={room?.canAttach ? loadFile : undefined}
                        thumbnail={(id) => localPreviews.current.get(id)}
                      />
                      <MessageOptions
                        text={entry.text}
                        groupSpeaker={
                          target.kind === "group"
                            ? entry.role === "user" ? t("你") : entry.author || t("智能体")
                            : undefined
                        }
                        quote={
                          writable && entry.text.trim()
                            ? () => {
                                const current = draftRef.current;
                                const botId = entry.role === "assistant" &&
                                  (target.kind === "group" ? entry.botId : room.bot?.id);
                                if (!botId || current.goalMode) {
                                  update({ ...current, quote: undefined, text: quoteText(entry.text, current.text) });
                                  return;
                                }
                                update({
                                  ...current,
                                  quote: {
                                    botId,
                                    speaker: entry.author,
                                    text: entry.text,
                                    recipientId: target.kind === "group" ? botId : undefined,
                                  },
                                });
                              }
                            : undefined
                        }
                      />
                      <BubbleClock at={entry.createdAt} />
                      {entry.local && (
                        <div
                          className="orca-send-state"
                          aria-live="polite"
                          data-send-phase={entry.local.phase}
                        >
                          <span>
                            {t(
                              entry.local.phase === "sending"
                                ? "正在发送…"
                                : entry.local.phase === "accepted"
                                  ? "已提交，正在同步…"
                                  : entry.local.phase === "uncertain"
                                    ? "发送结果待确认"
                                    : "发送失败",
                            )}
                          </span>
                          {entry.local.error && <span>{entry.local.error}</span>}
                          {!archived && ["rejected", "uncertain"].includes(
                            entry.local.phase,
                          ) && (
                            <button
                              type="button"
                              className="text-button"
                              disabled={busy || submitting}
                              onClick={() =>
                                void send(
                                  entry.local?.delivery || "queue",
                                  entry.local,
                                )
                              }
                            >
                              {t("重试发送")}
                            </button>
                          )}
                          {entry.local.phase === "rejected" && (
                            <button
                              type="button"
                              className="text-button"
                              onClick={() =>
                                changeOutbox((entries) =>
                                  entries.filter((row) => row.id !== entry.id),
                                )
                              }
                            >
                              {t("移除")}
                            </button>
                          )}
                        </div>
                      )}
                    </article>
                  </div>
                </Fragment>
              ))}
              {room?.thinking?.map(({ id, author, botId }) => (
                <div key={id} className="orca-message-row is-assistant">
                  <OrcaAvatar
                    name={author}
                    workspace={workspace}
                    bot={
                      botId
                        ? room.members?.find((bot) => bot.id === botId)
                        : room.bot
                    }
                  />
                  <div className="orca-message orca-thinking">
                    <small>{author}</small>
                    <ReplyTyping label={t("思考中")} />
                  </div>
                </div>
              ))}
              {room?.needsAttention && (
                <p role="status">{t("请在 Orca 中处理智能体的待确认请求。")}</p>
              )}
            </>
          )}
          {hasOffscreenUnread && Boolean(unread?.ids.length) && (
            <button
              type="button"
              className="button orca-unread-jump"
              onClick={() => {
                if (jumpUnread() || !messages.current) return;
                if ((older ? older.before : room?.before) && !historyBusy)
                  void loadEarlier();
              }}
            >
              ↓ {unread?.count ? t("{0} 条新消息", [unread.count]) : t("查看新消息")}
            </button>
          )}
        </div>
        {writable && <ForwardDraft append={text => {
          const current = draftRef.current;
          update({...current, text: current.text ? current.text + "\n" + text : text});
        }} />}
        {archived ? (
          <div className="archived-notice orca-archived-notice">
            <span>{t("此会话已归档")}</span>
            <Button disabled={!room || archivePending} onClick={() => void changeArchive()}>
              {t("取消归档")}
            </Button>
          </div>
        ) : (
          <OrcaComposer
            workspace={workspace}
            quoteCard={!edit && draft.quote && (
              <BotQuoteCard
                workspace={workspace}
                bot={quotedBot}
                speaker={draft.quote.speaker}
                text={draft.quote.text}
                onClear={() => update({ ...draftRef.current, quote: undefined })}
                onSettings={(id, quick) => setBotView({ id, edit: true, quick })}
                audience={target.kind === "group" ? {
                  members: room?.members || [],
                  recipient: draft.quote.recipientId,
                  change: (recipientId) => {
                    const current = draftRef.current;
                    if (current.quote) update({ ...current, quote: { ...current.quote, recipientId } });
                  },
                } : undefined}
              />
            )}
            inputHistory={
              room
                ? {
                    scope: draftKey,
                    read: () =>
                      confirmed
                        .filter(
                          (message) =>
                            message.role === "user" &&
                            message.recallable !== false,
                        )
                        .map((message) => message.text),
                  }
                : undefined
            }
            completionContext={
              room
                ? {
                    scope: draftKey,
                    kind: `orca-${target.kind}`,
                    id: target.id,
                    history: confirmed
                      .filter((message) => message.text && !message.streaming)
                      .slice(-12)
                      .map((message) => ({
                        role: message.role,
                        content: message.text,
                      })),
                  }
                : undefined
            }
            goalMode={Boolean(!edit && draft.goalMode)}
            goalBusy={goalBusy}
            goalControl={
              goalState?.supported || draft.goalMode ? (
                <button
                  type="button"
                  className="button orca-goal-toggle"
                  aria-label={goalLabel}
                  title={goalLabel}
                  aria-pressed={Boolean(draft.goalMode)}
                  disabled={
                    !!draft.quote ||
                    busy ||
                    submitting ||
                    archivePending ||
                    Boolean(fileProgress)
                  }
                  onClick={() => {
                    const current = draftRef.current;
                    if (!current.goalMode && current.files?.length) {
                      setSendIssue(t("请先移除附件，再设定目标。"));
                      return;
                    }
                    update({ ...current, goalMode: !current.goalMode });
                    setSendIssue("");
                  }}
                >
                  <Target size={19} aria-hidden="true" />
                  <span>{goalLabel}</span>
                </button>
              ) : undefined
            }
            goalBanner={
              goalState?.goal && (
                <OrcaGoalBanner
                  goal={goalState.goal}
                  busy={busy || submitting || archivePending || Boolean(edit)}
                  onChange={(change) => void changeGoal(change)}
                  onEdit={() => editGoal()}
                />
              )
            }
            draft={edit ? editDraft : draft}
            room={room}
            disabled={!room || archivePending || (target.kind === "group" && !room.revision)}
            busy={busy}
            sending={submitting}
            issue={sendIssue}
            editing={edit?.messageId}
            fileProgress={fileProgress}
            canAttach={Boolean(room?.canAttach && (!edit || room.queueImageEdit))}
            model={
              room && target.kind !== "group" ? (
                <Button
                  className="orca-model-control"
                  icon="down"
                  title={t("选择模型")}
                  disabled={busy || submitting}
                  onClick={() => {
                    setSettings("model");
                    void refreshOptions();
                  }}
                >
                  <span>
                    {options?.models.find((item) => item.id === options.model)
                      ?.label || t("模型")}
                  </span>
                </Button>
              ) : undefined
            }
            loadFile={loadFile}
            thumbnail={(id) => localPreviews.current.get(id)}
            onAttach={(files) => void addFiles(files)}
            onRemoveFile={(id) => {
              const remove = (current: OrcaDraft) => ({
                ...current,
                files: current.files?.filter((file) => file.id !== id),
              });
              if (edit) setEditDraft(remove);
              else update(remove(draftRef.current));
            }}
            onEdit={(entry) => void beginEdit(entry)}
            onCancelEdit={() => {
              upload.current?.abort();
              setEdit(undefined);
              setEditDraft({ text: "" });
              setSendIssue("");
            }}
            onSaveEdit={() => void saveEdit()}
            onChange={(text) => {
              if (edit) setEditDraft((current) => ({ ...current, text }));
              else update({ ...draftRef.current, text });
            }}
            onSend={(delivery) => void send(delivery)}
            onStop={
              room?.working && (target.kind === "group" || room.stopToken)
                ? () => void stop()
                : undefined
            }
            onQueue={(action, messageId, beforeMessageId) =>
              void manageQueue(action, messageId, beforeMessageId)
            }
          />
        )}
      </section>
    </div>
  );
}
