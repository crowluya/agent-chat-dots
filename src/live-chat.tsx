import { Fragment } from "react";
import { getTheme, subscribeTheme } from "./theme";
import { quoteText } from "./messenger.ts";
import { ChatSurface, ComposerMore, ForwardDraft, BubbleClock, MessageOptions, MessageTime } from "./chat-controls";
import { useResultTimeline, ResultSettings, useResultSources, useResultList } from "./result-feed";
import {
  OrcaNewChat,
  OrcaRoom,
  matchesOrcaSearch,
  orcaPath,
  type OrcaTarget,
  orcaTarget,
  useOrcaChat,
} from "./orca-chat";
import { GroupBotPanel, type GroupBotView } from "./orca-settings";
import { OrcaAvatar, OrcaGroupAvatar } from "./orca-identity";
import { useChatComposer } from "./use-chat-composer.ts";
import { nativeEvents } from "./native-events";
import { boundStorageKey } from "./bound-storage";
import {
  cachePrincipal,
  chatCachePrincipal,
  managementKey,
} from "./management-client";
import { useChatSessionCache } from "./chat-cache-provider";
import { useChatReadingPosition } from "./use-chat-reading-position";
import { usePageVisible } from "./use-viewport";
import {
  AttachmentUploadProgress,
  useAttachmentUploads,
} from "./attachment-upload-progress";
import { getLocale, subscribeLocale } from "./i18n.ts";
import { t as translate } from "./i18n.ts";
import { FileExplorer } from "./file-explorer";
import { ChatHistoryFrame } from "./chat-history-frame";
import { GroupRichEditor, type RichEditorHandle } from "./group-rich-editor";
import { inlineImageIDs, removeImageReference } from "./inline-attachments";
import { InlineAttachmentMessage } from "./inline-attachment-message";
import { ContextUsageAvatar } from "./context-usage-avatar";
import {
  reconcileDirectHistory,
  directConfirmed,
  applyDirectPage,
} from "./direct-history";
import {
  historyCacheKey,
  HISTORY_FIRST_PAGE,
  HISTORY_CACHE_ROWS,
} from "./chat-history-cache";
import {
  GroupAutomationSummary,
  GroupAutomationsDialog,
} from "./group-automations";
import { GroupResourcesDialog, GroupResourceSummary } from "./group-resources";
import { ResizeHandle, useChatLayout } from "./chat-layout";
import {
  RemoteDesktopSlot,
  useRemoteDesktops,
} from "./remote-desktop-sessions";
import { GroupSquads, type GroupLinks } from "./group-squads";
import { AgentAvatar } from "./agent-avatar";
import { GroupMemberPicker } from "./group-member-picker";
import {
  groupMemberKeys,
  isOrcaMemberKey,
  memberFromKey,
  orcaGroupAgents,
} from "./group-members";
import type { OrcaBot } from "./orca-chat-model";
import { chatWorking } from "./chat-working";
import { WorkStatus } from "./work-status";
import { AttachmentCard, FilePreview } from "./attachment-preview";
import {
  memo,
  useSyncExternalStore,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Avatar,
  Badge,
  Button,
  Card,
  Empty,
  Icon,
  IconButton,
  Modal,
  SearchBox,
} from "./ui";
import {
  api,
  activityOrder,
  bytes,
  ApiError,
  copyText,
  dateLabel,
  errorText,
  jsonBody,
  mergeMessages,
  statusText,
  type Agent,
  type Attachment,
  type ChatMessage,
  type ChatSession,
  type Cursor,
  type DraftRestore,
  type Group,
  type MessagePage,
  type PendingTask,
  type TaskLog,
  type Issue,
} from "./api";
import type { AppContext } from "./live";
import { markdownBlocks, type Block } from "./markdown";
import {
  conversationActivities,
  issueReferences,
  messagePreview,
  decodeGroupMessage,
  type ConversationActivity,
} from "./chat-model";
import {
  AgentCapabilities,
  RelatedIssues,
  NativeChatReply,
} from "./chat-cards";
import { useNative } from "./use-native";
import { orderedLogs } from "./tool-activity";
import { conversationRows } from "./chat-reply-model";
import { readSequence } from "./read-sequence";
import {
  readTaskMessages,
  TASK_MESSAGE_POLL_MS,
  TASK_MESSAGE_RECONCILE_MS,
} from "./task-messages";
import { metricEvents } from "./metrics-events";
import { readFlight } from "./read-flight";
import {
  groupMessage,
  groupRecipient,
  groupProject,
  mentionedRecipient,
  WORKSPACE_PROJECT,
} from "./group-chat";
import { IssueGroupRoom } from "./issue-group-room";
import { LiveSystem, IssueDialog } from "./live-modules";

type TextActions = {
  onIssue?: (id: string) => void;
  onProject?: (id: string) => void;
  onAgent?: (id: string) => void;
};
function inline(text: string, actions: TextActions): ReactNode[] {
  return text
    .split(
      /(`[^`\n]+`|\*\*\*[^\n]+?\*\*\*|\*\*[^\n]+?\*\*(?!\*)|\*[^*\n]+\*|\[[^\]\n]+\]\((?:https?:\/\/|mention:\/\/(?:issue|project|agent|orca-bot)\/)[^\s)]+\)|https?:\/\/[^\s<>]+|\b[A-Z][A-Z0-9]{1,12}-[1-9]\d*\b)/g,
    )
    .map((part, i) => {
      if (/^[A-Z][A-Z0-9]{1,12}-[1-9]\d*$/.test(part) && actions.onIssue)
        return (
          <button
            className="inline-mention"
            key={i}
            onClick={() => actions.onIssue!(part)}
          >
            {part}
          </button>
        );
      if (part.startsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
      if (part.startsWith("***"))
        return (
          <strong key={i}>
            <em>{inline(part.slice(3, -3), actions)}</em>
          </strong>
        );
      if (part.startsWith("**"))
        return <strong key={i}>{inline(part.slice(2, -2), actions)}</strong>;
      if (part.startsWith("*"))
        return <em key={i}>{inline(part.slice(1, -1), actions)}</em>;
      const md = part.match(/^\[([^\]]+)\]\(([^\s)]+)\)$/);
      const link = md?.[2] || (/^https?:\/\//.test(part) ? part : null);
      const mention = link?.match(
        /^mention:\/\/(issue|project|agent|orca-bot)\/([a-f0-9-]{36})$/i,
      );
      if (mention) {
        if (mention[1].toLowerCase() === "orca-bot")
          return (
            <span className="inline-mention" key={i}>
              {md?.[1] || "Orca Bot"}
            </span>
          );
        const action =
          mention[1] === "issue"
            ? actions.onIssue
            : mention[1] === "project"
              ? actions.onProject
              : actions.onAgent;
        return action ? (
          <button
            className="inline-mention"
            key={i}
            onClick={() => action(mention[2])}
          >
            {md?.[1] || mention[1]}
          </button>
        ) : (
          md?.[1] || mention[1]
        );
      }
      return link && /^https?:\/\//.test(link) ? (
        <a key={i} href={link} target="_blank" rel="noopener noreferrer">
          {md?.[1] || part}
        </a>
      ) : (
        part
      );
    });
}
function MarkdownBlocks({
  blocks,
  actions,
}: {
  blocks: Block[];
  actions: TextActions;
}) {
  return (
    <>
      {blocks.map((block, i) => {
        switch (block.type) {
          case "heading":
            return (
              <div
                role="heading"
                aria-level={block.level + 1}
                className={`markdown-heading level-${block.level}`}
                key={i}
              >
                {inline(block.text, actions)}
              </div>
            );
          case "code":
            return (
              <pre key={i}>
                <code>{block.text}</code>
              </pre>
            );
          case "rule":
            return <hr key={i} />;
          case "quote":
            return (
              <blockquote key={i}>
                <MarkdownBlocks blocks={block.blocks} actions={actions} />
              </blockquote>
            );
          case "table":
            return (
              <div className="markdown-table" key={i}>
                <table>
                  <thead>
                    <tr>
                      {block.head.map((c, n) => (
                        <th key={n}>{inline(c, actions)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, n) => (
                      <tr key={n}>
                        {block.head.map((_, c) => (
                          <td key={c}>{inline(row[c] || "", actions)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "list": {
            const items = block.items.map((item, n) => (
              <li key={n}>
                {item.checked != null && (
                  <input
                    type="checkbox"
                    disabled
                    checked={item.checked}
                    aria-label={
                      item.checked ? translate("已完成") : translate("未完成")
                    }
                  />
                )}
                <MarkdownBlocks blocks={item.blocks} actions={actions} />
              </li>
            ));
            return block.ordered ? (
              <ol key={i} start={block.start}>
                {items}
              </ol>
            ) : (
              <ul key={i}>{items}</ul>
            );
          }
          case "paragraph":
            return (
              <p className="markdown-paragraph" key={i}>
                {inline(block.text, actions)}
              </p>
            );
        }
      })}
    </>
  );
}
export const MessageText = memo(function MessageText({
  text,
  ...actions
}: { text: string } & TextActions) {
  useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  const prs = [
    ...new Set(
      text.match(
        /https:\/\/github\.com\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+\/pull\/\d+/g,
      ) || [],
    ),
  ];
  return (
    <div className="rich-message">
      <MarkdownBlocks blocks={markdownBlocks(text)} actions={actions} />
      {prs.map((url) => {
        const parts = new URL(url).pathname.split("/");
        return (
          <a
            className="native-pr-card"
            key={url}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Icon name="github" size={28} />
            <span>
              <strong>Pull Request #{parts[4]}</strong>
              <small>
                {parts[1]} / {parts[2]}
              </small>
            </span>
            <Icon name="external" size={17} />
          </a>
        );
      })}
    </div>
  );
});

interface Squad {
  id: string;
  name: string;
  description?: string;
  leader_id: string;
  archived_at?: string;
  member_count?: number;
}
function visibleGroupMessage(content: string, group?: Group) {
  return decodeGroupMessage(content, group?.id);
}
type PendingFile = Attachment & {
  target: string;
  session: string;
  owned: boolean;
};
type Dialog =
  | "new"
  | "group"
  | "manage-group"
  | "menu"
  | "rename"
  | "delete"
  | "emoji"
  | "mention"
  | null;

export function LiveChat({ ctx, path }: { ctx: AppContext; path: string }) {
  const orcaChat = useOrcaChat(ctx);
  const selectedOrca = orcaTarget(path.split("?")[0]);
  const creatingOrca = path.split("?")[0] === "/chat/orca/new";
  const selectedOrcaArchived = selectedOrca?.kind === "direct"
    ? orcaChat.catalog?.conversations.find(
        (row) => row.kind === "direct" && row.id === selectedOrca.id,
      )?.archived
    : undefined;
  const pageVisible = usePageVisible();
  const cache = useChatSessionCache();
  const { workspace, agents, projects, runtimes, notify, go } = ctx;
  const [sessions, setSessions] = useState<ChatSession[]>(
      () => cache.sessions.get("list") || [],
    ),
    [groups, setGroups] = useState<Group[]>(
      () => cache.groups.get("list") || [],
    ),
    [messages, setMessages] = useState<ChatMessage[]>([]);
  const { data: systemActivities } = useNative<ConversationActivity[]>(
    "/app/chat-overview",
    ctx,
    [],
  );
  const work = useNative<{
    tasks: {
      chat_session_id: string;
      task_id?: string;
      status: string;
      created_at?: string;
    }[];
  }>("/api/chat/pending-tasks", ctx, { tasks: [] });
  const openProject = useCallback(
    (id: string) => go(`/chat/system/projects/${id}`),
    [go],
  );
  const openAgent = useCallback((id: string) => go(`/agents/${id}`), [go]);
  const theme = useSyncExternalStore(subscribeTheme, getTheme, getTheme);
  const [listView, setListView] = useState<"active" | "orca" | "archived" | "unread">(
    () => (selectedOrca || creatingOrca ? "orca" : "active"),
  );
  useEffect(() => {
    if (selectedOrcaArchived) setListView("archived");
  }, [selectedOrca?.id, selectedOrcaArchived]);
  const unreadOnly = theme === "whatsapp" && listView === "unread";
  const archived = listView === "archived";
  const orcaOnly = listView === "orca" && orcaChat.available === true;
  const [search, setSearch] = useState(""),
    [dialog, setDialog] = useState<Dialog>(null),
    [drawer, setDrawer] = useState(
      () =>
        cache.drawer ??
        (innerWidth > 1000 && !path.startsWith("/chat/groups/")),
    );
  useEffect(() => {
    cache.drawer = drawer;
  }, [cache, drawer]);
  const [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(
      () => !cache.sessions.get("list") || !cache.groups.get("list"),
    ),
    [messageLoading, setMessageLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [historyBridging, setHistoryBridging] = useState(false);
  const [validatedScope, setValidatedScope] = useState("");
  const historyCache = cache.direct,
    groupHistoryCache = cache.group;
  const sessionListReads = useRef(readSequence()),
    groupListReads = useRef(readSequence());
  const latestHistory = useRef<ChatMessage[]>([]);
  latestHistory.current = messages;
  const historyStatus = useRef(
    new Map<string, { revision: number; error: string }>(),
  );
  const [stateErrors, setStateErrors] = useState<Record<string, string>>({});
  const parts = path.split("?")[0].split("/").filter(Boolean),
    isGroup = parts[1] === "groups",
    system = parts[1] === "system" ? parts[2] : "";
  const targetID =
      parts[1] === "orca" || parts[1] === "system" ? "" : parts[2] || "",
    target = `${isGroup ? "group" : "session"}:${targetID}`;
  const queueFilesKey = boundStorageKey(
    sessionStorage,
    ctx.management.client.context,
    "queue-files",
    `acs-queue-files:${ctx.user.id}:${workspace.id}`,
  );
  const [uploading, setUploading] = useState<string[]>([]),
    [pending, setPending] = useState<Record<string, PendingTask>>({}),
    [restores, setRestores] = useState<DraftRestore[]>([]);
  const [logs, setLogs] = useState<Record<string, TaskLog[]>>({}),
    [logTask, setLogTask] = useState(""),
    [logSession, setLogSession] = useState(""),
    [logError, setLogError] = useState("");
  const [cursors, setCursors] = useState<Record<string, Cursor | null>>({}),
    [moreLoading, setMoreLoading] = useState(false),
    [filePreview, setFilePreview] = useState<Attachment | null>(null);
  const panels = useChatLayout(
    boundStorageKey(
      localStorage,
      ctx.management.client.context,
      "chat-layout",
      `acs-chat-layout:${ctx.user.id}:${workspace.id}`,
    ),
    drawer,
    theme === "whatsapp",
  );
  const [resourcesOpen, setResourcesOpen] = useState(false);
  const [automationsOpen, setAutomationsOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const desktops = useRemoteDesktops();
  const [vncWidth, setVncWidth] = useState(600);
  const [issueID, setIssueID] = useState("");
  const draftKey = boundStorageKey(
    sessionStorage,
    ctx.management.client.context,
    "live-drafts",
    `acs-live-drafts:${ctx.user.id}:${workspace.id}`,
  );
  type DirectDraft = {
    restores: string[];
    text: string;
    files: PendingFile[];
    recipient: string;
    project: string;
  };
  const sendKey = managementKey(
    ctx.management.client.context,
    isGroup ? "composer-legacy-group" : "composer-direct",
    targetID,
  );
  const composers = cache.composers;
  const composer = useChatComposer<DirectDraft>(
    composers,
    sendKey,
    () => {
      let text = "",
        files: PendingFile[] = [];
      try {
        text =
          JSON.parse(sessionStorage.getItem(draftKey) || "{}")[target] || "";
      } catch {}
      try {
        files = JSON.parse(
          sessionStorage.getItem(queueFilesKey) || "[]",
        ).filter(
          (f: PendingFile) =>
            f?.id &&
            f.session &&
            f.target === target &&
            typeof f.owned === "boolean",
        );
      } catch {}
      let restores: string[] = [];
      try {
        const saved = JSON.parse(
          sessionStorage.getItem(draftKey + ":restores") || "{}",
        )[target];
        if (Array.isArray(saved))
          restores = saved
            .filter((id): id is string => typeof id === "string")
            .slice(-256);
      } catch {}
      return { text, files, recipient: "", project: "", restores };
    },
    (value) => {
      let texts: Record<string, string> = {},
        saved: PendingFile[] = [];
      try {
        texts = JSON.parse(sessionStorage.getItem(draftKey) || "{}");
      } catch {}
      try {
        saved = JSON.parse(sessionStorage.getItem(queueFilesKey) || "[]");
      } catch {}
      let restored: Record<string, string[]> = {};
      try {
        restored = JSON.parse(
          sessionStorage.getItem(draftKey + ":restores") || "{}",
        );
      } catch {}
      sessionStorage.setItem(
        draftKey + ":restores",
        JSON.stringify({ ...restored, [target]: value.restores }),
      );
      sessionStorage.setItem(
        draftKey,
        JSON.stringify({ ...texts, [target]: value.text }),
      );
      sessionStorage.setItem(
        queueFilesKey,
        JSON.stringify([
          ...saved.filter((f) => f.target !== target),
          ...value.files,
        ]),
      );
    },
  );
  const files = composer.draft.files,
    recipient = composer.draft.recipient,
    projectID = composer.draft.project;
  const drafts: Record<string, string> = { [target]: composer.draft.text };
  const setDrafts = (
    update: (drafts: Record<string, string>) => Record<string, string>,
  ) =>
    composers.edit<DirectDraft>(sendKey, (old) => ({
      ...old,
      text: update({ [target]: old.text })[target] || "",
    }));
  const setFiles = (update: (files: PendingFile[]) => PendingFile[]) =>
    composers.edit<DirectDraft>(sendKey, (old) => ({
      ...old,
      files: update(old.files),
    }));
  const setRecipient = (value: string) =>
    composers.edit<DirectDraft>(sendKey, (old) => ({
      ...old,
      recipient: value,
    }));
  const setProjectID = (value: string) =>
    composers.edit<DirectDraft>(sendKey, (old) => ({ ...old, project: value }));
  const sending = composer.attempt?.phase === "pending";
  const unknown =
    composer.attempt?.phase === "uncertain"
      ? { [target]: composer.attempt }
      : {};
  const group = groups.find((g) => g.id === targetID),
    session = !isGroup ? sessions.find((s) => s.id === targetID) : undefined;
  useLayoutEffect(() => {
    if (
      (isGroup && group) ||
      (!isGroup && session) ||
      (selectedOrca && orcaChat.available)
    )
      cache.lastPath = path;
  }, [cache, path, isGroup, group, session, selectedOrca, orcaChat.available]);
  const activeRecipient = group ? groupRecipient(group, recipient) : recipient;
  const activeProject = group ? groupProject(group, projectID) : "";
  const agent = agents.find(
    (a) => a.id === (isGroup ? activeRecipient : session?.agent_id),
  );
  const vncMembers = group
    ? group.agent_ids
        .map((id) => agents.find((a) => a.id === id))
        .filter((a): a is Agent => !!a?.runtime_id)
    : [];
  const vncGroupAgent = desktops.scopes[target]?.agentID;
  const vncAgent = isGroup
    ? vncMembers.find((a) => a.id === vncGroupAgent) ||
      vncMembers.find((a) => a.id === group?.captain_id) ||
      vncMembers[0]
    : agent;
  const vncOpen =
    !!vncAgent &&
    !!desktops.scopes[target]?.visible &&
    (isGroup ? !!group : !!session);
  const toggleFiles = () => {
    setDrawer(false);
    desktops.hide(target);
    setFilesOpen((v) => !v);
  };
  const toggleDesktop = () => {
    setFilesOpen(false);
    setDrawer(false);
    if (vncOpen) desktops.hide(target);
    else if (vncAgent)
      desktops.show({
        scope: target,
        agent: vncAgent,
        session,
        group: isGroup ? group : undefined,
      });
  };
  useLayoutEffect(
    () => desktops.syncGroups(groups),
    [groups, desktops.syncGroups],
  );
  const sourceSessions = useMemo(
    () => (isGroup ? [] : session ? [session.id] : []),
    [isGroup, group?.lanes, session?.id],
  );
  useEffect(() => {
    setBotView(undefined);
    if (isGroup) setDrawer(false);
    setResourcesOpen(false);
    setAutomationsOpen(false);
  }, [isGroup, targetID, workspace.id]);
  const sourcesKey = sourceSessions.join(",");
  const historyKey = historyCacheKey(
    chatCachePrincipal(ctx.management.client.context),
    workspace.id,
    "direct",
    targetID,
  );
  const sourcesRef = useRef<string[]>([]);
  sourcesRef.current = sourceSessions;
  const messageReads = useRef(readSequence()),
    listReads = useRef(readSequence());
  const messageFlights = useRef(readFlight<void>()),
    listFlights =
      useRef(readFlight<{ sessions: ChatSession[]; groups: Group[] }>());
  const stateFlights = useRef(readFlight<void>());
  const historyControllers = useRef(new Map<number, AbortController>());
  const generation = useRef(0),
    currentTarget = useRef(target);
  currentTarget.current = target;
  const uploadRef = useRef<HTMLInputElement>(null),
    draftRef = useRef<RichEditorHandle>(null),
    endRef = useRef<HTMLDivElement>(null),
    scrollRef = useRef<HTMLDivElement>(null),
    autoScroll = useRef(true);
  const appliedRestores = {
    current: {
      has: (id: string) =>
        composers.get<DirectDraft>(sendKey).draft.restores.includes(id),
      add: (id: string) =>
        composers.edit<DirectDraft>(sendKey, (old) => ({
          ...old,
          restores: [...new Set([...old.restores, id])].slice(-256),
        })),
    },
  };
  const messageIDs = useRef<string[]>([]);
  messageIDs.current = messages.map((m) => m.id);
  const markReadIDs = useRef(cache.reads);
  useChatReadingPosition(
    historyKey,
    scrollRef,
    autoScroll,
    !isGroup &&
      !messageLoading &&
      messages.some((m) => m.chat_session_id === targetID),
  );
  const attachmentUploads = useAttachmentUploads(
    managementKey(ctx.management.client.context, "chat-target", target),
    workspace.id,
  );
  const currentFiles = files.filter((f) => f.target === target),
    draft = drafts[target] || "";
  const setDraft = (value: string) =>
    setDrafts((d) => ({ ...d, [target]: value }));
  const knownPending = Object.fromEntries(
    work.data.tasks
      .filter(
        (t) =>
          t.task_id && ["running", "queued", "dispatched"].includes(t.status),
      )
      .map((t) => [
        t.chat_session_id,
        { ...t, supports_queue: false } as PendingTask,
      ]),
  );
  const allPending = Object.entries({ ...knownPending, ...pending }).filter(
    ([id, p]) => sourceSessions.includes(id) && p.task_id,
  );
  const queuedMessages = (pending: PendingTask) => {
    const head =
      pending.status === "queued"
        ? messages.find(
            (m) => m.role === "user" && m.task_id === pending.task_id,
          )
        : undefined;
    return [
      ...(head
        ? [
            {
              task_id: pending.task_id!,
              message_id: head.id,
              content: head.content,
              status: "queued",
              created_at: head.created_at,
            },
          ]
        : []),
      ...(pending.queued_tasks || []),
    ];
  };
  const isArchived =
    session?.status === "archived" || group?.status === "archived";
  const results = useResultList();
  const timeline = useResultTimeline(
    ctx,
    session ? "direct/" + session.id : "",
  );
  useResultSources([
    ...messages
      .slice(-40)
      .filter(
        (m) => m.role === "assistant" && m.chat_session_id === session?.id,
      )
      .map((m) => ({
        room: "direct/" + m.chat_session_id,
        content: m.content,
        at: m.created_at,
        agent: session?.agent_id,
      })),
    ...sessions
      .filter(
        (s) =>
          s.status === "active" &&
          s.last_message?.role === "assistant" &&
          !groups.some((g) => Object.values(g.lanes).includes(s.id)),
      )
      .map((s) => ({
        room: "direct/" + s.id,
        content: s.last_message!.content,
        at: s.last_message!.created_at,
        agent: s.agent_id,
      })),
  ]);
  const activities = orcaOnly
    ? []
    : conversationActivities(sessions, groups, systemActivities, archived)
        .map((row) => {
          const key = row.kind + "/" + row.id;
          const receipt = results.latest(key);
          return receipt
            ? {
                ...row,
                summary: results.caption(receipt),
                at: receipt.at,
                unread: (row.unread || 0) + results.count(key),
              }
            : row;
        })
        .filter((row) => {
          if (unreadOnly && !row.unread) return false;
          if (!search.trim()) return true;
          const memberIDs =
            row.kind === "group"
              ? groups.find((g) => g.id === row.id)?.agent_ids || []
              : row.kind === "direct"
                ? [sessions.find((s) => s.id === row.id)?.agent_id]
                : [];
          return `${row.title} ${row.summary} ${memberIDs.map((id) => agents.find((a) => a.id === id)?.name || "").join(" ")}`
            .toLowerCase()
            .includes(search.toLowerCase());
        })
        .sort(
          (a, b) =>
            Number(!!b.pinned) - Number(!!a.pinned) ||
            Date.parse(b.at) - Date.parse(a.at),
        );
  const orcaConversations = (orcaChat.catalog?.conversations || []).filter(
    (row) => {
      if (Boolean(row.archived) !== archived || !matchesOrcaSearch(row, search)) return false;
      if (!unreadOnly) return true;
      const key = row.kind + "/" + row.id;
      const unread = ctx.orcaUnread.rooms[key];
      return Boolean(unread?.ids.length || unread?.count || results.count("orca/" + key));
    },
  );
  const listLoading = orcaOnly ? orcaChat.loading : loading;
  const loadLists = useCallback(async () => {
    const ticket = listReads.current.start();
    return listFlights.current(`${workspace.id}:${ticket.epoch}`, async () => {
      const st = sessionListReads.current.start(),
        gt = groupListReads.current.start();
      const results = await Promise.allSettled([
        api<ChatSession[]>("/api/chat/sessions?status=all", workspace.id).then(
          (ss) => {
            if (
              listReads.current.valid(ticket) &&
              sessionListReads.current.accept(st)
            ) {
              cache.sessions.set("list", ss);
              setSessions(ss);
            }
            return ss;
          },
        ),
        api<Group[]>("/app/groups", workspace.id).then((gg) => {
          if (
            listReads.current.valid(ticket) &&
            groupListReads.current.accept(gt)
          ) {
            cache.groups.set("list", gg);
            setGroups(gg);
          }
          return gg;
        }),
      ]);
      const failed = results.find((r) => r.status === "rejected");
      if (failed?.status === "rejected") {
        if (
          listReads.current.valid(ticket) &&
          [401, 403, 404, 410].includes(Number(failed.reason?.status))
        ) {
          cache.clear();
          setSessions([]);
          setGroups([]);
          setError(errorText(failed.reason));
        }
        throw failed.reason;
      }
      return {
        sessions: (results[0] as PromiseFulfilledResult<ChatSession[]>).value,
        groups: (results[1] as PromiseFulfilledResult<Group[]>).value,
      };
    });
  }, [workspace.id, cache]);
  useEffect(
    () => () => {
      listReads.current.invalidate();
      sessionListReads.current.invalidate();
      groupListReads.current.invalidate();
    },
    [],
  );
  useEffect(() => {
    let active = true;
    void loadLists()
      .catch((e) => {
        if (active) setError(errorText(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [loadLists, ctx.dataVersion]);
  useEffect(() => {
    // Local group updates also need to converge after a missed SSE frame or
    // when a suspended phone tab resumes. Coalesce through the existing reads.
    const refresh = () => {
      if (document.visibilityState === "visible")
        void loadLists().catch(() => {});
    };
    const timer = setInterval(refresh, 5000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [loadLists]);
  const reconcile = useCallback(
    async (gen: number) => {
      if (document.hidden) return;
      const ticket = messageReads.current.start();
      const ids = sourcesRef.current;
      if (!ids.length) return;
      const navigation = historyControllers.current.get(gen)?.signal;
      if (!navigation || navigation.aborted) return;
      const current = () =>
        gen === generation.current && messageReads.current.valid(ticket);
      const read = async <T,>(endpoint: string, label: string) => {
        const timeout = AbortSignal.timeout(15000);
        try {
          const signal = AbortSignal.any([navigation, timeout]);
          return /messages\/page\?limit=20$/.test(endpoint)
            ? await cache.pages.read<T>(endpoint, workspace.id, signal)
            : await api<T>(endpoint, workspace.id, { signal });
        } catch (error) {
          if (timeout.aborted && !navigation.aborted)
            throw new ApiError(
              translate("{0}读取超时，请重试。", [label]),
              408,
            );
          throw error;
        }
      };
      // Queue status and cancelled-draft recovery must not gate the transcript.
      // Each channel coalesces and updates independently, including failures.
      const syncState = () => {
        for (const id of ids) {
          for (const kind of ["pending-task", "draft-restores"] as const) {
            const key = `${id}:${kind}`;
            void stateFlights.current(
              `${workspace.id}:${gen}:${ticket.epoch}:${key}`,
              async () => {
                try {
                  if (kind === "pending-task") {
                    const queue = await read<PendingTask>(
                      `/api/chat/sessions/${id}/pending-task`,
                      translate("回复状态"),
                    );
                    if (!current()) return;
                    setPending((p) => ({ ...p, [id]: queue }));
                  } else {
                    const drafts = await read<{ restores: DraftRestore[] }>(
                      `/api/chat/sessions/${id}/draft-restores`,
                      translate("草稿恢复"),
                    );
                    if (!current()) return;
                    setRestores((rows) => [
                      ...rows.filter((r) => r.chat_session_id !== id),
                      ...drafts.restores,
                    ]);
                  }
                  setStateErrors((errors) => {
                    const next = { ...errors };
                    delete next[key];
                    return next;
                  });
                } catch (error) {
                  if (current())
                    setStateErrors((errors) => ({
                      ...errors,
                      [key]: translate("{0}暂时无法同步，正在重试。", [
                        kind === "pending-task"
                          ? translate("回复状态")
                          : translate("草稿恢复"),
                      ]),
                    }));
                }
              },
            );
          }
        }
      };
      const history = messageFlights.current(
        `${workspace.id}:${gen}:${ticket.epoch}:${ids.join(",")}`,
        async () => {
          const applyStatus = (id: string, error: string) => {
            if (
              !current() ||
              (historyStatus.current.get(id)?.revision || 0) >= ticket.revision
            )
              return false;
            historyStatus.current.set(id, { revision: ticket.revision, error });
            const errors = [...historyStatus.current.values()]
              .map((row) => row.error)
              .filter(Boolean);
            setHistoryError(errors.length ? errors.join("；") : "");
            setMessageLoading(false);
            return true;
          };
          const results = await Promise.allSettled(
            ids.map(async (id) => {
              const roomKey = historyCacheKey(
                chatCachePrincipal(ctx.management.client.context),
                workspace.id,
                "direct",
                id,
              );
              // Capture the contiguous baseline before starting the read: the
              // shared background response may notify this view first.
              const starting = historyCache.get(roomKey);
              const known = directConfirmed(
                starting
                  ? {
                      ...starting,
                      messages: latestHistory.current.filter(
                        (m) => m.chat_session_id === id,
                      ),
                    }
                  : undefined,
              );
              let page: MessagePage,
                reset = false;
              try {
                const latest = await read<MessagePage>(
                  `/api/chat/sessions/${id}/messages/page?limit=${HISTORY_FIRST_PAGE}`,
                  translate("聊天记录"),
                );
                if (!current()) return;
                const snapshot = historyCache.get(roomKey);
                // Publish the authoritative tail before bridging any older gap.
                setMessageLoading(false);
                const provisional = applyDirectPage(
                  {
                    messages: latestHistory.current.filter(
                      (m) => m.chat_session_id === id,
                    ),
                    cursors: snapshot?.cursors || {},
                    confirmedIds: snapshot?.confirmedIds,
                  },
                  id,
                  latest,
                );
                // Navigation during gap repair must not promote the tail into
                // a contiguous baseline before the missing pages arrive.
                const previewRows =
                  provisional.messages.slice(-HISTORY_CACHE_ROWS);
                const previewCursors = { ...provisional.cursors };
                if (
                  previewRows.length < provisional.messages.length &&
                  previewRows[0]
                )
                  previewCursors[id] = {
                    id: previewRows[0].id,
                    created_at: previewRows[0].created_at,
                  };
                historyCache.set(roomKey, {
                  ...provisional,
                  messages: previewRows,
                  cursors: previewCursors,
                  confirmedIds: known.map((m) => m.id),
                });
                latestHistory.current = provisional.messages;
                setMessages(provisional.messages);
                setHistoryBridging(
                  !!(
                    known.length &&
                    latest.has_more &&
                    latest.messages.length &&
                    !latest.messages.some((m) =>
                      known.some((old) => old.id === m.id),
                    )
                  ),
                );
                const update = await reconcileDirectHistory(
                  latest,
                  known,
                  (cursor) =>
                    read<MessagePage>(
                      `/api/chat/sessions/${id}/messages/page?${new URLSearchParams({ limit: "50", before_created_at: cursor.created_at, before_id: cursor.id })}`,
                      translate("补齐聊天记录"),
                    ),
                );
                page = update.page;
                reset = update.reset;
              } catch (error) {
                if (current()) setHistoryBridging(false);
                if (
                  applyStatus(id, errorText(error)) &&
                  error instanceof ApiError &&
                  [401, 403, 404, 410].includes(error.status)
                ) {
                  composers.invalidate(
                    managementKey(
                      ctx.management.client.context,
                      "composer-direct",
                      id,
                    ),
                  );
                  historyCache.delete(
                    historyCacheKey(
                      chatCachePrincipal(ctx.management.client.context),
                      workspace.id,
                      "direct",
                      id,
                    ),
                  );
                  setValidatedScope("");
                  cache.positions.delete(roomKey);
                  cache.reads.delete(id);
                  setMessages((previous) =>
                    previous.filter((m) => m.chat_session_id !== id),
                  );
                  setCursors((previous) => {
                    const next = { ...previous };
                    delete next[id];
                    return next;
                  });
                }
                throw error;
              }
              if (current()) setHistoryBridging(false);
              if (!applyStatus(id, "")) return;
              composers.allow(
                managementKey(
                  ctx.management.client.context,
                  "composer-direct",
                  id,
                ),
              );
              setValidatedScope(
                historyCacheKey(
                  chatCachePrincipal(ctx.management.client.context),
                  workspace.id,
                  "direct",
                  id,
                ),
              );
              setError((value) =>
                value ===
                translate("消息已发送，聊天记录同步暂时失败，正在重试。")
                  ? ""
                  : value,
              );

              const snapshot = historyCache.get(roomKey);
              const update = applyDirectPage(
                {
                  messages: latestHistory.current.filter(
                    (m) => m.chat_session_id === id,
                  ),
                  cursors: snapshot?.cursors || {},
                  confirmedIds: snapshot?.confirmedIds,
                },
                id,
                page,
                reset,
              );
              const kept = update.messages.slice(-HISTORY_CACHE_ROWS);
              const savedCursors = { ...update.cursors };
              if (kept.length < update.messages.length && kept[0])
                savedCursors[id] = {
                  id: kept[0].id,
                  created_at: kept[0].created_at,
                };
              historyCache.set(
                roomKey,
                { ...update, messages: kept, cursors: savedCursors },
                "sync",
              );
              latestHistory.current = update.messages;
              setMessages(update.messages);
              setCursors(update.cursors);
              const last = page.messages.at(-1);
              if (last && markReadIDs.current.get(id) !== last.id) {
                markReadIDs.current.set(id, last.id);
                void api(`/api/chat/sessions/${id}/read`, workspace.id, {
                  method: "POST",
                })
                  .then(() => loadLists())
                  .catch(() => {
                    if (markReadIDs.current.get(id) === last.id)
                      markReadIDs.current.delete(id);
                  });
              }
            }),
          );
          if (results.every((row) => row.status === "rejected")) {
            const failed = results[0];
            if (failed.status === "rejected") throw failed.reason;
          }
        },
      );
      syncState();
      return history;
    },
    [workspace.id, ctx.user.id, loadLists, historyCache],
  );
  useEffect(() => {
    if (validatedScope !== historyKey || sourceSessions.length !== 1) return;
    const owned = messages.filter((m) => m.chat_session_id === targetID),
      kept = owned.slice(-HISTORY_CACHE_ROWS);
    const next = { ...cursors };
    if (kept.length < owned.length && kept[0])
      next[targetID] = { id: kept[0].id, created_at: kept[0].created_at };
    historyCache.set(historyKey, { messages: kept, cursors: next });
  }, [
    messages,
    cursors,
    validatedScope,
    historyKey,
    targetID,
    sourcesKey,
    historyCache,
  ]);
  useLayoutEffect(() => {
    generation.current++;
    const gen = generation.current;
    const cached = !isGroup ? historyCache.get(historyKey) : undefined;
    latestHistory.current = cached?.messages || [];
    setMessages(latestHistory.current);
    setValidatedScope("");
    historyStatus.current.clear();
    setCursors(cached?.cursors || {});
    setPending({});
    setRestores([]);
    setError("");
    setHistoryError("");
    setHistoryBridging(false);
    setStateErrors({});
    setDialog(null);
    setLogTask("");
    autoScroll.current = true;
    if (!sourceSessions.length) {
      setMessageLoading(false);
      return;
    }
    const controller = new AbortController();
    historyControllers.current.set(gen, controller);
    setMessageLoading(!cached);
    void reconcile(gen).catch(() => {});
    const poll = setInterval(() => void reconcile(gen).catch(() => {}), 4000);
    return () => {
      clearInterval(poll);
      historyControllers.current.get(gen)?.abort();
      historyControllers.current.delete(gen);
      readTaskMessages.cancel(
        cachePrincipal(ctx.management.client.context),
        workspace.id,
      );
      generation.current++;
    };
    // A lane is added only after a group member actually receives a message.
  }, [target, sourcesKey, reconcile]);
  useEffect(() => {
    if (isGroup || sourceSessions.length !== 1) return;
    return cache.subscribe("direct", historyKey, () => {
      const snapshot = historyCache.get(historyKey);
      const next = snapshot
        ? mergeMessages(latestHistory.current, snapshot.messages)
        : [];
      latestHistory.current = next;
      setMessages(next);
      setCursors(snapshot?.cursors || {});
      setMessageLoading(false);
      if (!snapshot) setValidatedScope("");
    });
  }, [cache, historyCache, historyKey, isGroup, sourcesKey]);
  function retryHistory() {
    const gen = generation.current;
    messageReads.current.invalidate();
    historyControllers.current.get(gen)?.abort();
    historyControllers.current.set(gen, new AbortController());
    setHistoryError("");
    setMessageLoading(!messages.length);
    void reconcile(gen).catch(() => {});
  }
  useEffect(() => {
    if (pageVisible) return;
    const gen = generation.current;
    messageReads.current.invalidate();
    historyControllers.current.get(gen)?.abort();
    historyControllers.current.set(gen, new AbortController());
  }, [pageVisible]);
  useEffect(() => {
    if (!pageVisible) return;
    return nativeEvents.subscribe(ctx.management.client.context, (frame) => {
      const p = frame.payload || {};
      if (frame.type === "task:message") {
        if (
          typeof p.task_id !== "string" ||
          typeof p.seq !== "number" ||
          !Number.isSafeInteger(p.seq) ||
          p.seq < 0
        )
          return;
        setLogs((all) => {
          const list = all[p.task_id as string] || [];
          const entry = p as unknown as TaskLog;
          return {
            ...all,
            [entry.task_id]: [
              ...list.filter((l) => l.seq !== entry.seq),
              entry,
            ].sort((a, b) => a.seq - b.seq),
          };
        });
        return;
      }
      if (/^(chat:|task:)/.test(frame.type)) {
        if (frame.type !== "chat:session_read")
          void loadLists().catch(() => {});
        if (
          sourceSessions.includes(String(p.chat_session_id)) &&
          frame.type !== "chat:session_read"
        )
          void reconcile(generation.current).catch(() => {});
      }
    });
  }, [
    managementKey(ctx.management.client.context, "events"),
    loadLists,
    reconcile,
    sourcesKey,
    pageVisible,
  ]);
  useEffect(() => {
    if (!ctx.connected || !pageVisible) return;
    void loadLists().catch(() => {});
    void reconcile(generation.current).catch(() => {});
  }, [ctx.connected, ctx.dataVersion, loadLists, reconcile, pageVisible]);
  useEffect(() => {
    if (autoScroll.current && scrollRef.current)
      scrollRef.current.scrollTo({
        top: scrollRef.current.scrollHeight,
        behavior: "instant",
      });
  }, [messages, logs]);
  const lastLogReads = useRef(new Map<string, number>());
  const loadLogs = useCallback(
    async (task: string, signal?: AbortSignal) => {
      const rows = await readTaskMessages(
        cachePrincipal(ctx.management.client.context),
        workspace.id,
        task,
        signal,
        "foreground",
      );
      if (signal?.aborted) return;
      setLogs((all) => ({
        ...all,
        [task]: orderedLogs([...rows, ...(all[task] || [])]),
      }));
    },
    [ctx.user.id, workspace.id],
  );
  useEffect(() => {
    const ids = allPending.map(([, p]) => p.task_id!).filter(Boolean);
    if (!ids.length || !pageVisible) return;
    const controller = new AbortController();
    for (const id of ids) void loadLogs(id, controller.signal).catch(() => {});
    const timer = setInterval(() => {
      for (const id of ids) {
        // Live metrics arrive immediately; retain a slower transcript reconcile.
        if (
          metricEvents.get(
            cachePrincipal(ctx.management.client.context),
            workspace.id,
            id,
          ).connected &&
          Date.now() - (lastLogReads.current.get(id) || 0) <
            TASK_MESSAGE_RECONCILE_MS
        )
          continue;
        lastLogReads.current.set(id, Date.now());
        void loadLogs(id, controller.signal).catch(() => {});
      }
    }, TASK_MESSAGE_POLL_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
      for (const id of ids) lastLogReads.current.delete(id);
    };
  }, [allPending.map(([, p]) => p.task_id).join(","), loadLogs, pageVisible]);
  useEffect(() => {
    if (!logTask || !pageVisible) return;
    const controller = new AbortController();
    setLogError("");
    const read = () =>
      void loadLogs(logTask, controller.signal).catch((e) => {
        if (!controller.signal.aborted) setLogError(errorText(e));
      });
    read();
    const active = allPending.some(
      ([, pending]) => pending.task_id === logTask,
    );
    const timer = active ? setInterval(read, TASK_MESSAGE_POLL_MS) : undefined;
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [
    logTask,
    loadLogs,
    pageVisible,
    allPending.map(([, p]) => p.task_id).join(","),
  ]);
  async function act(key: string, action: () => Promise<void>) {
    if (
      busy ||
      (composers.get<DirectDraft>(sendKey).attempt &&
        key !== "reconcile" &&
        key !== "reload")
    )
      return;
    setBusy(key);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
      notify(errorText(e));
    } finally {
      setBusy("");
    }
  }
  async function saveGroupChange(patch: Partial<Group>) {
    if (!group) return;
    const saved = await api<Group>(
      `/app/groups/${group.id}`,
      workspace.id,
      jsonBody({ ...patch, expected_revision: group.revision || 0 }, "PATCH"),
    );
    listReads.current.invalidate();
    setGroups((rows) => rows.map((g) => (g.id === saved.id ? saved : g)));
    setDialog(null);
    void loadLists().catch(() => {});
  }
  async function ensureSession(
    receiver = activeRecipient,
    project = activeProject,
  ) {
    if (!isGroup) {
      if (!session) throw Error(translate("请先选择会话"));
      return session.id;
    }
    if (!group) throw Error(translate("群聊不存在"));
    const result = await api<{ session_id: string }>(
      `/app/groups/${group.id}/lane`,
      workspace.id,
      jsonBody({
        agent_id: receiver,
        project_id: project || null,
      }),
    );
    listReads.current.invalidate();
    setGroups((rows) =>
      rows.map((g) =>
        g.id === group.id
          ? {
              ...g,
              lanes: {
                ...g.lanes,
                [`${receiver}:${project}`]: result.session_id,
              },
            }
          : g,
      ),
    );
    return result.session_id;
  }
  async function send() {
    const key = target,
      state = composers.get<DirectDraft>(sendKey);
    const submitted = state.draft,
      submittedFiles = submitted.files.filter((f) => f.target === key);
    if (
      state.attempt ||
      state.composing ||
      validatedScope !== historyKey ||
      uploading.includes(key) ||
      isArchived ||
      (!submitted.text.trim() && !submittedFiles.length)
    )
      return;
    const attempt = composers.begin<DirectDraft>(sendKey, {
      content: submitted.text.trim() || translate("请查看附件。"),
      ids: submittedFiles.map((f) => f.id),
      prior: [...messageIDs.current],
      session: session?.id || "",
    });
    if (!attempt) return;
    setError("");
    const userContent = submitted.text.trim() || translate("请查看附件。");
    let content = userContent;
    const attachmentIDs = submittedFiles.map((f) => f.id),
      prior = [...messageIDs.current];
    let id = "",
      attempted = false;
    try {
      const receiver = group
        ? mentionedRecipient(userContent, group, agents, activeRecipient) ||
          activeRecipient
        : "";
      if (group) {
        if (submittedFiles.length && receiver !== activeRecipient)
          throw Error(
            translate("附件已绑定接收者，请先移除附件再更换 @ 成员。"),
          );
        content = groupMessage({
          content: userContent,
          group,
          agents,
          projects,
          recipient: receiver,
          project: activeProject,
          messages,
          sessions,
        });
      }
      id = await ensureSession(receiver, activeProject);
      if (submittedFiles.some((f) => f.session !== id))
        throw Error(
          translate(
            "附件属于另一个群成员的会话，请先移除附件或切换回原接收者。",
          ),
        );
      if (
        !composers.prepare(sendKey, attempt, {
          content,
          ids: attachmentIDs,
          prior,
          session: id,
        })
      )
        return;
      attempted = true;
      const result = await api<{
        message_id: string;
        task_id: string;
        created_at: string;
        attachment_ids: string[] | null;
        queued: boolean;
      }>(
        `/api/chat/sessions/${id}/messages`,
        workspace.id,
        jsonBody({ content, attachment_ids: attachmentIDs }),
      );
      if (
        typeof result?.message_id !== "string" ||
        !result.message_id ||
        typeof result.task_id !== "string" ||
        !result.task_id ||
        typeof result.created_at !== "string" ||
        !Number.isFinite(Date.parse(result.created_at)) ||
        (result.attachment_ids != null &&
          (!Array.isArray(result.attachment_ids) ||
            result.attachment_ids.some((id) => typeof id !== "string"))) ||
        (attachmentIDs.length > 0 && !Object.hasOwn(result, "attachment_ids"))
      )
        throw new ApiError(
          translate("未收到完整的发送确认，请刷新聊天记录核对。"),
          502,
          true,
        );
      messageReads.current.invalidate();
      listReads.current.invalidate();
      const bound = result.attachment_ids || [];
      if (
        !composers.acknowledge<DirectDraft>(
          sendKey,
          attempt,
          (current, _submitted, unchanged) => ({
            ...current,
            text: unchanged
              ? ""
              : bound.reduce(
                  (text, id) => removeImageReference(text, id),
                  current.text,
                ),
            files: current.files.filter((f) => !bound.includes(f.id)),
            recipient: unchanged && group ? "" : current.recipient,
          }),
        )
      )
        return;
      cache.ingest(
        chatCachePrincipal(ctx.management.client.context),
        workspace.id,
        {
          type: "chat:message",
          payload: {
            chat_session_id: id,
            message_id: result.message_id,
            role: "user",
            content,
            task_id: result.task_id,
            created_at: result.created_at,
          },
        },
      );
      if (
        bound.length !== attachmentIDs.length &&
        currentTarget.current === key
      )
        notify(translate("消息已发送，但部分附件未绑定，请检查附件后再发送。"));
      if (currentTarget.current === key) {
        autoScroll.current = true;
        setMessages((m) =>
          mergeMessages(m, [
            {
              id: result.message_id,
              chat_session_id: id,
              role: "user",
              content,
              task_id: result.task_id,
              created_at: result.created_at,
              attachments: submittedFiles.filter((f) => bound.includes(f.id)),
            },
          ]),
        );
        if (!result.queued)
          setPending((p) => ({
            ...p,
            [id]: {
              ...p[id],
              task_id: result.task_id,
              status: "queued",
              created_at: result.created_at,
              supports_queue: p[id]?.supports_queue ?? false,
            },
          }));
      }
      // The native POST has acknowledged delivery. A subsequent read failure
      // must neither block the composer nor turn this into an uncertain send.
      void Promise.all([
        loadLists(),
        currentTarget.current === key
          ? reconcile(generation.current)
          : Promise.resolve(),
      ]).catch(() => {
        if (currentTarget.current === key)
          setError(translate("消息已发送，聊天记录同步暂时失败，正在重试。"));
      });
    } catch (e) {
      attempt.payload = { content, ids: attachmentIDs, prior, session: id };
      composers.fail(
        sendKey,
        attempt,
        errorText(e),
        attempted && e instanceof ApiError && e.uncertain,
      );
    }
  }
  async function reconcileUnknown() {
    const attempt = composers.get<DirectDraft>(sendKey).attempt;
    if (!attempt || attempt.phase !== "uncertain") return;
    const entry = attempt.payload;
    const page = await api<MessagePage>(
      `/api/chat/sessions/${entry.session}/messages/page?limit=100`,
      workspace.id,
    );
    const found = page.messages.filter(
      (m) =>
        m.role === "user" &&
        m.content === entry.content &&
        !entry.prior.includes(m.id),
    );
    if (currentTarget.current !== target) return;
    await reconcile(generation.current);
    if (currentTarget.current !== target) return;
    if (found.length === 1) {
      notify(
        translate(
          "历史中找到一条相同内容，请核对是否为本次消息；不会自动解除发送限制。",
        ),
      );
    } else
      notify(
        found.length
          ? translate("发现多条相同消息，请查看历史后确认。")
          : translate("当前历史中尚未找到。请核对聊天记录后再决定是否重发。"),
      );
  }
  async function upload(
    selected: File[],
    uploaded: (file: Attachment, index: number) => void,
  ) {
    const key = target;
    if (
      !targetID ||
      isArchived ||
      uploading.includes(key) ||
      composers.get<DirectDraft>(sendKey).attempt
    )
      return;
    setUploading((v) => [...v, key]);
    setError("");
    try {
      const id = await ensureSession();
      await attachmentUploads.start(selected, id, (row, index) => {
        const saved = { ...row, target: key, session: id, owned: true };
        setFiles((f) => [...f, saved]);
        uploaded(saved, index);
      });
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      notify(errorText(e));
      setError(errorText(e));
    } finally {
      setUploading((v) => v.filter((x) => x !== key));
    }
  }
  async function removeFile(file: PendingFile) {
    if (composers.get<DirectDraft>(sendKey).attempt)
      throw Error(translate("消息发送结果待确认，附件暂时不能修改。"));
    if (file.owned)
      await api(`/api/attachments/${file.id}`, workspace.id, {
        method: "DELETE",
      });
    setFiles((fs) => fs.filter((f) => f.id !== file.id));
    setDrafts((ds) => ({
      ...ds,
      [file.target]: removeImageReference(ds[file.target] || "", file.id),
    }));
  }
  async function loadMore() {
    setMoreLoading(true);
    const gen = generation.current;
    const container = scrollRef.current;
    const before = container?.scrollHeight || 0;
    autoScroll.current = false;
    try {
      for (const [id, cursor] of Object.entries(cursors)) {
        if (!cursor) continue;
        const query = new URLSearchParams({
          limit: "50",
          before_created_at: cursor.created_at,
          before_id: cursor.id,
        });
        const page = await api<MessagePage>(
          `/api/chat/sessions/${id}/messages/page?${query}`,
          workspace.id,
        );
        if (gen !== generation.current) return;
        setMessages((m) => mergeMessages(page.messages, m));
        setCursors((c) => ({
          ...c,
          [id]: page.has_more ? page.next_cursor || null : null,
        }));
      }
      requestAnimationFrame(() => {
        if (container) container.scrollTop += container.scrollHeight - before;
      });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setMoreLoading(false);
    }
  }
  async function cancel(id: string) {
    await api(`/api/tasks/${id}/cancel`, workspace.id, {
      ...jsonBody({}),
      headers: { "X-Client-Capabilities": "chat-draft-restore-v1" },
    });
    await reconcile(generation.current);
    notify(translate("已请求停止回复，稍后可恢复取消的消息。"));
  }
  useEffect(() => {
    if (new URLSearchParams(path.split("?")[1]).get("new") === "group")
      setDialog("group");
  }, [path]);
  const title = isGroup ? group?.title : session?.title || agent?.name;
  const sessionWorking = (id: string) => {
    if (pending[id] && !stateErrors[`${id}:pending-task`])
      return chatWorking([pending[id].status]);
    return (
      !work.stale &&
      chatWorking(
        (work.data.tasks || [])
          .filter((t) => t.chat_session_id === id)
          .map((t) => t.status),
      )
    );
  };
  const rows = session && !isGroup ? conversationRows(messages, allPending) : [];
  const rowTime = (row?: (typeof rows)[number]) =>
    row?.kind === "user" ? row.message.created_at : row?.messages[0]?.created_at;
  const quoteMessage = (text: string) => {
    setDraft(quoteText(text, draft));
    draftRef.current?.focus();
  };
  const [botView, setBotView] = useState<GroupBotView>();
  const selectGroupMember = useRef<(id: string) => boolean>(null);
  const members = group ? groupMemberKeys(group) : [];
  const memberBots = group ? orcaGroupAgents(orcaChat.catalog?.bots || [], group.members) : [];
  const currentBot = botView && memberBots.find(
    (entry) => entry.orca?.id === botView.id && members.includes(entry.id),
  );
  function addressMember(id: string) {
    if (!selectGroupMember.current?.(id)) return false;
    if (!panels.desktop) setDrawer(false);
    return true;
  }
  const renderSession = (s: ChatSession) => {
    const a = agents.find((a) => a.id === s.agent_id);
    const result=results.latest("direct/"+s.id), unread=s.unread_count+results.count("direct/"+s.id);
    const working = s.status === "active" && sessionWorking(s.id);
    return (
      <button
        key={s.id}
        aria-current={!isGroup && targetID===s.id ? "page" : undefined}
        data-pinned={s.pinned || undefined}
        data-conversation-kind="direct"
        data-conversation-id={s.id}
        className={`conversation ${!isGroup && targetID === s.id ? "active" : ""} ${working ? "is-working" : ""}`}
        onClick={() => go(`/chat/direct/${s.id}`)}
      >
        <AgentAvatar agent={a} />
        <div className="row-text">
          <strong>
            {s.pinned && <Icon name="pin" size={12} />}{" "}
            {s.title || a?.name || translate("新会话")}
          </strong>
          <span>
            {result?results.caption(result):s.last_message?.failure_reason
              ? translate("回复失败")
              : messagePreview(
                  s.last_message?.content || translate("还没有消息"),
                )}
          </span>
        </div>
        <div className="row-meta">
          <small>{dateLabel(result?.at||s.last_message?.created_at || s.updated_at)}</small>
          {working && <WorkStatus />}
          {unread > 0 && <b className="count" aria-label={translate("未读消息") + " " + unread}>{unread > 99 ? "99+" : unread}</b>}
        </div>
      </button>
    );
  };
  return (
    <>
      {system === "projects" ? (
        <ProjectAccountSidebar ctx={ctx} selected={parts[3]} />
      ) : (
        <aside
          className="secondary chat-sidebar"
          style={panels.desktop ? { width: panels.sizes.sidebar } : undefined}
        >
          <div className="sidebar-heading">
            {theme === "qq" && (
              <button className="qq-profile" aria-label={translate("我")} onClick={() => go("/me")}>
                <Avatar name={ctx.user.name} size="small" />
              </button>
            )}
            <h1>{translate("聊天")}</h1>
            <small className="workspace-caption">{workspace.name}</small>
            <IconButton
              icon="plus"
              title={translate("新建会话")}
              onClick={() => setDialog("new")}
            />
          </div>
          <div className="search-row">
            <SearchBox
              value={search}
              onChange={setSearch}
              placeholder={translate("搜索会话名称、已加载摘要…")}
            />
          </div>
          <div className="chat-list-tabs">
            <button
              type="button"
              className={!archived && !orcaOnly && !unreadOnly ? "active" : ""}
              aria-pressed={!archived && !orcaOnly && !unreadOnly}
              onClick={() => setListView("active")}
            >
              {translate("会话")}
            </button>
            {theme === "whatsapp" && (
              <button
                type="button"
                className={unreadOnly ? "active" : ""}
                aria-pressed={unreadOnly}
                onClick={() => setListView("unread")}
              >
                {translate("未读")}
              </button>
            )}
            {orcaChat.available && (
              <button
                type="button"
                className={orcaOnly ? "active" : ""}
                aria-pressed={orcaOnly}
                onClick={() => setListView("orca")}
              >
                Orca
                {ctx.orcaUnread.hasUnread && (
                  <span className="orca-unread-dot" role="img" aria-label={translate("未读消息")} />
                )}
              </button>
            )}
            <button
              type="button"
              className={archived ? "active" : ""}
              aria-pressed={archived}
              onClick={() => setListView("archived")}
            >
              {translate("已归档")}
            </button>
            <IconButton
              icon="refresh"
              title={translate("刷新会话")}
              onClick={() =>
                void act("reload", async () => {
                  orcaChat.refresh();
                  await loadLists();
                  await reconcile(generation.current);
                })
              }
            />
          </div>
          <div className="sidebar-scroll unified-conversations">
            {listLoading && (
              <p className="list-empty" role="status">
                {translate("正在加载会话…")}
              </p>
            )}
            {activities
              .map((row) => {
                if (row.kind === "direct")
                  return renderSession(sessions.find((s) => s.id === row.id)!);
                const selected =
                  row.kind === "group"
                    ? isGroup && row.id === targetID
                    : system === row.id;
                const working =
                  row.kind === "group" &&
                  chatWorking(
                    groups.find(
                      (g) => g.id === row.id && g.status !== "archived",
                    )?.work_states || [],
                  );
                return (
                  <button
                    key={`${row.kind}:${row.id}`}
                    className={`conversation ${selected ? "active" : ""} ${working ? "is-working" : ""}`}
                    aria-current={selected ? "page" : undefined}
                    data-pinned={row.pinned || undefined}
                    data-conversation-kind={row.kind}
                    data-conversation-id={row.id}
                    onClick={() =>
                      go(
                        `/chat/${row.kind === "group" ? "groups" : "system"}/${row.id}`,
                      )
                    }
                  >
                    <Avatar
                      icon={
                        row.kind === "group"
                          ? "users"
                          : row.id === "automations"
                            ? "bot"
                            : "file"
                      }
                      color={
                        row.kind === "group"
                          ? "teal"
                          : row.id === "tasks"
                            ? "green"
                            : "solid-blue"
                      }
                    />
                    <div className="row-text">
                      <strong>{row.title}</strong>
                      <span>
                        {row.unavailable
                          ? translate("动态暂时无法读取")
                          : row.summary}
                      </span>
                    </div>
                    <div className="row-meta">
                      <small>{dateLabel(row.at)}</small>
                      {working && <WorkStatus />}
                      {!!row.unread && (
                        <b className="count" title={translate("未读消息")}>
                          {row.unread > 99 ? "99+" : row.unread}
                        </b>
                      )}
                      {!!row.badge && (
                        <span
                          className="review-count"
                          title={translate("待审核 Issue 数")}
                        >
                          {translate("待审")}
                          {row.badge}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            {orcaConversations.map((row) => {
              const unread = ctx.orcaUnread.rooms[row.kind + "/" + row.id];
              const taskUnread = results.count("orca/" + row.kind + "/" + row.id);
              const count = (unread?.count || 0) + taskUnread;
              const unreadLabel = count > 99 ? "99+" : count || "";
              const hasUnread = Boolean(unread?.ids.length || count);
              return (
                <button
                  key={`${row.kind}:${row.id}`}
                  className={`conversation ${selectedOrca?.kind === row.kind && selectedOrca?.id === row.id ? "active" : ""} ${row.active ? "is-working" : ""}`}
                  aria-current={selectedOrca?.kind===row.kind && selectedOrca?.id===row.id ? "page" : undefined}
                  data-conversation-kind={`orca-${row.kind}`}
                  data-conversation-id={row.id}
                  onClick={() => go(orcaPath(row))}
                >
                  {row.kind === "group"
                    ? <OrcaGroupAvatar members={row.members} name={row.title} workspace={workspace.id} />
                    : <OrcaAvatar bot={row.bot} name={row.title} workspace={workspace.id} />}
                  <div className="row-text">
                    <strong>{row.title}</strong>
                    <span>
                      Orca ·{" "}
                      {row.kind === "group"
                        ? translate("Bot 群聊")
                        : row.kind === "bot"
                          ? translate("Bot 私聊")
                          : row.project}
                    </span>
                  </div>
                  {(row.active || hasUnread) && (
                    <div className="row-meta">
                      {row.active && <WorkStatus />}
                      {hasUnread && (
                        <span
                          className={unread?.count == null && !taskUnread ? "orca-unread-dot" : "count orca-unread-count"}
                          role="img"
                          aria-label={translate("未读消息") + " " + unreadLabel}
                        >
                          {unreadLabel}
                        </span>
                      )}
                    </div>
                  )}
                </button>
              );
            })}
            {(orcaChat.error || orcaChat.accessError) && (
              <div className="list-empty orca-sidebar-status" role="status">
                <span>{orcaChat.error || orcaChat.accessError}</span>
                <button
                  type="button"
                  className="text-button"
                  onClick={orcaChat.refresh}
                >
                  {translate("重试")}
                </button>
              </div>
            )}
            {orcaOnly &&
              !listLoading &&
              !orcaChat.error &&
              !orcaChat.accessError &&
              !orcaConversations.length && (
                <p className="list-empty">
                  {search.trim()
                    ? translate("没有匹配的结果")
                    : translate("还没有会话，点击 + 开始")}
                </p>
              )}
            {!orcaOnly &&
              !listLoading &&
              !activities.length &&
              !orcaChat.loading &&
              !orcaConversations.length && (
                <p className="list-empty">
                  {search.trim()
                    ? translate("没有匹配的结果")
                    : unreadOnly
                      ? translate("没有未读消息")
                      : archived
                        ? translate("没有已归档会话")
                        : translate("还没有会话，点击 + 开始")}
                </p>
              )}
          </div>
        </aside>
      )}
      {!system && panels.handle("sidebar", translate("会话列表宽度"))}
      <ChatSurface
        key={JSON.stringify([ctx.user.id, workspace.id, ctx.management.client.context.generation])}
        path={path.split("?")[0]}
        go={go}
        notify={notify}
        targets={() => [
          ...conversationActivities(sessions, groups, [], false)
            .filter(row => row.kind === "direct" || row.kind === "group")
            .map(row => ({
              path: "/chat/" + (row.kind === "group" ? "groups" : "direct") + "/" + row.id,
              title: (row.kind === "group" ? translate("群聊") : translate("私聊")) + " · " + (row.title || agents.find(a => a.id === sessions.find(session => session.id === row.id)?.agent_id)?.name || translate("新会话")),
            })),
          ...(orcaChat.catalog?.conversations || []).filter(row => !row.archived)
            .map(row => ({ path: orcaPath(row), title: "Orca · " + row.title })),
        ]}
      >
        {creatingOrca || selectedOrca ? (
          orcaChat.accessError ? (
            <Empty
              icon="alert"
              title={translate("Orca 连接失败")}
              subtitle={orcaChat.accessError}
            >
              <div className="header-actions">
                <Button onClick={() => go("/chat")}>
                  {translate("返回会话列表")}
                </Button>
                <Button primary onClick={orcaChat.refresh}>
                  {translate("重试")}
                </Button>
              </div>
            </Empty>
          ) : orcaChat.available === false ? (
            <Empty icon="lock" title={translate("会话不存在或无权访问")}>
              <div className="header-actions">
                <Button onClick={() => go("/chat")}>
                  {translate("返回会话列表")}
                </Button>
                <Button primary onClick={orcaChat.refresh}>
                  {translate("重试")}
                </Button>
              </div>
            </Empty>
          ) : !orcaChat.available ? (
            <Empty
              icon="chat"
              title="Orca"
              subtitle={translate("正在检查 Orca 访问权限…")}
            />
          ) : creatingOrca ? (
            orcaChat.catalog ? (
              <OrcaNewChat
                ctx={ctx}
                catalog={orcaChat.catalog}
                onCancel={() => go("/chat")}
                onCreated={(room) => {
                  orcaChat.refresh();
                  go(orcaPath(room));
                }}
              />
            ) : (
              <Empty
                icon={orcaChat.error ? "alert" : "chat"}
                title={orcaChat.error ? translate("Orca 连接失败") : "Orca"}
                subtitle={orcaChat.error || translate("正在加载会话…")}
              >
                <div className="header-actions">
                  <Button onClick={() => go("/chat")}>
                    {translate("返回会话列表")}
                  </Button>
                  <Button primary onClick={orcaChat.refresh}>
                    {translate("同步")}
                  </Button>
                </div>
              </Empty>
            )
          ) : (
            <OrcaRoom
              key={JSON.stringify([
                ctx.user.id,
                workspace.id,
                ctx.management.client.context.generation,
                selectedOrca,
              ])}
              ctx={ctx}
              target={selectedOrca!}
              generation={ctx.management.client.context.generation}
              nativeStreaming={!!orcaChat.nativeStreaming}
              bots={orcaChat.catalog?.bots || []}
              archivedHint={selectedOrcaArchived}
              onArchiveChanged={(archived) => {
                orcaChat.setArchived(selectedOrca!.id, archived);
                setListView(archived ? "archived" : "orca");
                if (archived) go("/chat");
              }}
              onRefresh={orcaChat.refresh}
              onBack={() => go("/chat")}
            />
          )
        ) : system ? (
          <LiveSystem
            ctx={ctx}
            kind={system}
            selected={parts[3]}
            onIssue={setIssueID}
          />
        ) : error && !session && !group ? (
          <Empty
            title={translate("会话加载失败")}
            subtitle={translate(error)}
            icon="alert"
          >
            <Button
              onClick={() =>
                void loadLists()
                  .then(() => setError(""))
                  .catch((e) => setError(errorText(e)))
              }
            >
              {translate("重新加载")}
            </Button>
          </Empty>
        ) : !session && !group ? (
          <Empty
            icon="chat"
            title={
              targetID && !loading
                ? translate("会话不存在或无权访问")
                : translate("开始一段对话")
            }
            subtitle={translate("选择一个智能体，或建立你的协作群。")}
          >
            <Button primary icon="plus" onClick={() => setDialog("new")}>
              {translate("新建会话")}
            </Button>
          </Empty>
        ) : (
          <div
            className={`chat-layout ${drawer ? "with-drawer" : ""} ${vncOpen ? "with-vnc" : ""}`}
            style={
              {
                ...panels.style,
                "--vnc-width": `${vncWidth}px`,
              } as import("react").CSSProperties
            }
          >
            {isGroup && group && currentBot?.orca && (
              <GroupBotPanel
                key={group.id + ":" + currentBot.id}
                groupContext={{ kind: "mixed", id: group.id }}
                bot={currentBot.orca}
                workspace={workspace.id}
                edit={botView?.edit}
                quick={botView?.quick}
                onSelect={isArchived ? undefined : () => addressMember(currentBot.id)}
                onOpen={async (botId) => {
                  const room = await api<OrcaTarget>(
                    "/app/orca/bot", workspace.id, jsonBody({ botId }),
                  );
                  orcaChat.refresh();
                  go(orcaPath(room));
                }}
                onSaved={orcaChat.refresh}
                onClose={() => setBotView(undefined)}
              />
            )}
            {isGroup && group ? (
              <IssueGroupRoom
                key={`${ctx.user.id}:${workspace.id}:${group.id}`}
                ctx={ctx}
                taskLogs={logs}
                historyCache={groupHistoryCache}
                group={group}
                selectMember={selectGroupMember}
                onBotProfile={(id) => setBotView({ id })}
                onQuoteSettings={(id, quick) => setBotView({ id, edit: true, quick })}
                orcaBots={orcaChat.catalog?.bots}
                onSettings={() => setDialog("manage-group")}
                onResources={() => setResourcesOpen(true)}
                onAutomations={() => setAutomationsOpen(true)}
                onInfo={() => {
                  setFilesOpen(false);
                  desktops.hide(target);
                  setDrawer((v) => !v);
                }}
                onDesktop={toggleDesktop}
                onFiles={toggleFiles}
                desktopAvailable={vncMembers.length > 0}
                infoOpen={drawer}
                composerHandle={panels.handle(
                  "composer",
                  translate("群聊输入区高度"),
                )}
                onMenu={() => setDialog("menu")}
                onIssue={setIssueID}
                onRefresh={loadLists}
                renderText={(text) => (
                  <MessageText
                    text={text}
                    onIssue={setIssueID}
                    onProject={openProject}
                    onAgent={openAgent}
                  />
                )}
              />
            ) : (
              <section
                className="chat-main direct-chat-room"
                data-chat-room={targetID}
              >
                <header
                  className={`chat-header ${sessionWorking(targetID) ? "is-working" : ""}`}
                >
                  <button
                    className="mobile-chat-back"
                    aria-label={translate("返回聊天列表")}
                    onClick={() => go("/chat")}
                  >
                    <Icon name="back" />
                  </button>
                  {isGroup ? (
                    <Avatar icon="users" color="teal" />
                  ) : (
                    <ContextUsageAvatar
                      ctx={ctx}
                      agentID={agent?.id}
                      task={
                        pending[targetID]?.task_id ||
                        messages
                          .filter((m) => m.chat_session_id === targetID)
                          .slice()
                          .reverse()
                          .find((m) => m.task_id)?.task_id
                      }
                      eager
                    />
                  )}
                  <div>
                    <h2>
                      <span className="chat-heading-label" title={title}>
                        {title}
                      </span>
                      {sessionWorking(targetID) && <WorkStatus />}
                      {!isGroup && !sessionWorking(targetID) && (
                        <span
                          className={`online ${runtimes.find((r) => r.id === agent?.runtime_id)?.status === "online" ? "" : "offline"}`}
                        >
                          {statusText[agent?.status || ""] ||
                            translate("状态未知")}
                        </span>
                      )}
                    </h2>
                    <p>
                      {isGroup
                        ? translate("{0} 个智能体 · 队长：{1}", [
                            group?.agent_ids.length,
                            agents.find((a) => a.id === group?.captain_id)
                              ?.name || translate("未设置"),
                          ])
                        : agent?.description || translate("与智能体协作")}
                    </p>
                  </div>
                  {isGroup && (
                    <details className="group-send-context" key={target}>
                      <summary>
                        {translate("发给")}{" "}
                        {agents.find((a) => a.id === activeRecipient)?.name ||
                          translate("队长")}{" "}
                        ·{" "}
                        {projects.find((p) => p.id === activeProject)?.title ||
                          translate("工作区上下文")}
                        <Icon name="down" size={12} />
                      </summary>
                      <div className="recipient-row">
                        <label>
                          {translate("发给")}
                          <select
                            aria-label={translate("群消息接收者")}
                            disabled={
                              currentFiles.length > 0 ||
                              uploading.includes(target)
                            }
                            value={activeRecipient || ""}
                            onChange={(e) => setRecipient(e.target.value)}
                          >
                            {group?.agent_ids.map((id) => (
                              <option value={id} key={id}>
                                {agents.find((a) => a.id === id)?.name ||
                                  translate("不可访问的成员")}
                                {group.captain_id === id
                                  ? translate(" · 队长")
                                  : ""}
                              </option>
                            ))}
                          </select>
                        </label>
                        {!!group?.project_ids.length && (
                          <label>
                            {translate("项目")}
                            <select
                              aria-label={translate("本条消息的项目上下文")}
                              disabled={
                                currentFiles.length > 0 ||
                                uploading.includes(target)
                              }
                              value={activeProject || WORKSPACE_PROJECT}
                              onChange={(e) => setProjectID(e.target.value)}
                            >
                              <option value={WORKSPACE_PROJECT}>
                                {translate("工作区上下文")}
                              </option>
                              {group.project_ids.map((id) => (
                                <option value={id} key={id}>
                                  {projects.find((p) => p.id === id)?.title ||
                                    translate("不可访问的项目")}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                      </div>
                    </details>
                  )}
                  <div className="header-actions">
                    {!isGroup && (
                      <IconButton
                        className="files-open-button"
                        icon="folder"
                        title={translate("浏览运行时文件")}
                        onClick={toggleFiles}
                      />
                    )}
                    {!isGroup && agent && (
                      <IconButton
                        icon="runtime"
                        title={translate("远程桌面")}
                        className="vnc-open-button"
                        onClick={toggleDesktop}
                      />
                    )}
                    <IconButton
                      icon="more"
                      title={translate("会话更多操作")}
                      onClick={() => setDialog("menu")}
                    />
                    <Button
                      icon={isGroup ? "settings" : "info"}
                      title={
                        isGroup ? translate("群设置") : translate("智能体信息")
                      }
                      onClick={() => {
                        setFilesOpen(false);
                        desktops.hide(target);
                        setDrawer((v) => !v);
                      }}
                    >
                      {isGroup ? translate("群设置") : undefined}
                    </Button>
                  </div>
                  {session && <ResultSettings key={session.id} ctx={ctx} room={"direct/" + session.id} />}
                </header>
                {!ctx.connected && (
                  <div className="connection-banner" role="status">
                    <Icon name="refresh" size={14} />
                    {translate(
                      "实时连接已断开，正在重连；消息将通过历史记录同步。",
                    )}
                    <button
                      onClick={() =>
                        void reconcile(generation.current).catch((e) =>
                          setError(errorText(e)),
                        )
                      }
                    >
                      {translate("立即刷新")}
                    </button>
                  </div>
                )}
                {!!Object.keys(stateErrors).length && (
                  <div className="connection-banner" role="status">
                    {Object.values(stateErrors).join(" ")}
                    <button onClick={retryHistory}>
                      {translate("重试同步")}
                    </button>
                  </div>
                )}
                {historyBridging && (
                  <small role="status" data-history-catching-up>
                    {translate("正在补齐离线期间的消息…")}
                  </small>
                )}
                {historyError && !!messages.length && (
                  <div className="connection-banner" role="alert">
                    {historyError}
                    <button onClick={retryHistory}>
                      {translate("重新读取")}
                    </button>
                  </div>
                )}
                <ChatHistoryFrame
                  key={target}
                  scrollRef={scrollRef}
                  following={autoScroll}
                  bottomThreshold={100}
                  messageIds={rows.map(row => row.key)}
                  points={messages
                    .filter((m) => m.role === "user")
                    .map((m) => ({
                      ...m,
                      content: visibleGroupMessage(m.content, group).text,
                    }))}
                >
                  <div
                    className="messages"
                    ref={scrollRef}
                    onScroll={() => {
                      const el = scrollRef.current;
                      if (el)
                        autoScroll.current =
                          el.scrollHeight - el.scrollTop - el.clientHeight <
                          100;
                    }}
                  >
                    {Object.values(cursors).some(Boolean) && (
                      <Button
                        className="load-earlier"
                        disabled={moreLoading}
                        onClick={() => void loadMore()}
                      >
                        {moreLoading
                          ? translate("正在加载…")
                          : translate("加载更早消息")}
                      </Button>
                    )}
                    {messageLoading ? (
                      <div className="message-empty" role="status">
                        <Icon name="loader" />
                        {translate("正在读取聊天记录…")}
                      </div>
                    ) : historyError && !messages.length ? (
                      <div className="history-read-error" role="alert">
                        <Empty
                          icon="alert"
                          title={translate("聊天记录暂时无法读取")}
                          subtitle={historyError}
                        >
                          <Button onClick={retryHistory}>
                            {translate("重新读取")}
                          </Button>
                        </Empty>
                      </div>
                    ) : !messages.length ? (
                      <div className="message-empty">
                        <AgentAvatar agent={agent} />
                        <h3>
                          {isGroup
                            ? translate("让协作开始吧")
                            : translate("你好，我是{0}", [
                                agent?.name || translate("智能体"),
                              ])}
                        </h3>
                        <p>
                          {isGroup
                            ? translate(
                                "默认由队长回复，也可以选择群内成员发起对话。",
                              )
                            : translate("发送一条消息，开始今天的协作。")}
                        </p>
                      </div>
                    ) : null}
                    {timeline(rows, rowTime, (row, index) => {
                      const time = <MessageTime at={rowTime(row)} previous={rowTime(rows[index - 1])} />;
                      if (row.kind === "user") {
                        const m = row.message;
                        const visible = visibleGroupMessage(m.content, group);
                        const snapshot = isGroup ? visible.context : null;
                        return (
                          <Fragment key={row.key}>
                            {time}
                            <div
                              className="message mine"
                              data-message-id={m.id}
                            >
                              <Avatar
                                color="slate"
                                size="small"
                                name={ctx.user.name}
                              />
                              <div className="message-body">
                                <MessageOptions
                                  text={visible.text}
                                  quote={
                                    visible.text.trim() && session?.status === "active" && !composer.attempt
                                      ? () => quoteMessage(visible.text)
                                      : undefined
                                  }
                                />
                                <div className="message-author">
                                  {translate("我")}
                                  <time>{dateLabel(m.created_at, true)}</time>
                                </div>
                                <div
                                  className={`bubble ${m.failure_reason ? "failed-bubble" : ""}`}
                                >
                                  {snapshot && (
                                    <details className="message-group-context">
                                      <summary>
                                        {translate("发送时上下文 ·")}
                                        {snapshot.members.length}{" "}
                                        {translate("个智能体 ·")}
                                        {snapshot.projects.length}{" "}
                                        {translate("个项目")}
                                      </summary>
                                      <p>
                                        {translate("发给：")}
                                        {snapshot.members.find(
                                          (a) => a.id === snapshot.recipient,
                                        )?.name || snapshot.recipient}
                                        <br />
                                        {translate("本次项目：")}
                                        {snapshot.projects.find(
                                          (p) => p.id === snapshot.active_project,
                                        )?.title || translate("工作区上下文")}
                                      </p>
                                    </details>
                                  )}
                                  <InlineAttachmentMessage
                                    text={visible.text}
                                    files={m.attachments}
                                    renderText={(text) => (
                                      <MessageText
                                        text={text}
                                        onIssue={setIssueID}
                                        onProject={openProject}
                                        onAgent={openAgent}
                                      />
                                    )}
                                    renderAttachment={(f) => (
                                      <AttachmentCard
                                        file={f}
                                        ctx={ctx}
                                        onOpen={setFilePreview}
                                      />
                                    )}
                                  />
                                  {!!issueReferences(visible.text).length && (
                                    <RelatedIssues
                                      ids={issueReferences(visible.text)}
                                      ctx={ctx}
                                      onIssue={setIssueID}
                                      onLogs={(id) => {
                                        setLogTask(id);
                                        setLogSession(m.chat_session_id);
                                      }}
                                    />
                                  )}
                                  {m.failure_reason && (
                                    <p className="inline-error">
                                      {m.failure_reason}
                                    </p>
                                  )}
                                  {m.attachments
                                    ?.filter(
                                      (f) =>
                                        !f.content_type.startsWith("image/") ||
                                        !inlineImageIDs(visible.text).has(f.id),
                                    )
                                    .map((f) => (
                                      <AttachmentCard
                                        key={f.id}
                                        file={f}
                                        ctx={ctx}
                                        onOpen={setFilePreview}
                                      />
                                    ))}
                                  <BubbleClock at={m.created_at} />
                                </div>
                              </div>
                            </div>
                          </Fragment>
                        );
                      }
                      const owner = sessions.find((s) => s.id === row.session);
                      const author =
                        agents.find((a) => a.id === owner?.agent_id) || agent;
                      const latest = row.messages.at(-1);
                      const replyText = row.messages.map(m => m.content).join("\n\n");
                      const attached = [
                        ...new Map(
                          row.messages
                            .flatMap((m) => m.attachments || [])
                            .map((f) => [f.id, f]),
                        ).values(),
                      ];
                      return (
                        <Fragment key={row.key}>
                          {time}
                          <div
                            className="message assistant"
                            data-reply-key={row.key}
                            data-message-id={latest?.id}
                          >
                            <AgentAvatar agent={author} size="small" />
                            <div className="message-body">
                              <MessageOptions
                                text={replyText}
                                quote={
                                  replyText.trim() && session?.status === "active" && !composer.attempt
                                    ? () => quoteMessage(replyText)
                                    : undefined
                                }
                              />
                              <div className="message-author">
                                {author?.name || translate("智能体")}{" "}
                                {latest && (
                                  <time>
                                    {dateLabel(latest.created_at, true)}
                                  </time>
                                )}
                              </div>
                              <NativeChatReply
                                ctx={ctx}
                                task={row.task}
                                agent={author?.id}
                                messages={row.messages}
                                liveRows={row.task ? logs[row.task] : undefined}
                                pending={row.pending}
                                renderText={(text) => (
                                  <div className="bubble">
                                    <MessageText
                                      text={text}
                                      onIssue={setIssueID}
                                      onProject={openProject}
                                      onAgent={openAgent}
                                    />
                                    {!!issueReferences(text).length && (
                                      <RelatedIssues
                                        ids={issueReferences(text)}
                                        ctx={ctx}
                                        onIssue={setIssueID}
                                        onLogs={(id) => {
                                          setLogTask(id);
                                          setLogSession(row.session);
                                        }}
                                      />
                                    )}
                                    <BubbleClock at={latest?.created_at} />
                                  </div>
                                )}
                              />
                              {latest?.failure_reason && (
                                <p className="inline-error">
                                  {translate("回复未完成：")}
                                  {latest.failure_reason}
                                </p>
                              )}
                              {attached.map((f) => (
                                <AttachmentCard
                                  key={f.id}
                                  file={f}
                                  ctx={ctx}
                                  onOpen={setFilePreview}
                                />
                              ))}
                              {!!latest?.quick_actions?.length && (
                                <div className="quick-actions">
                                  {latest.quick_actions.map((a, i) => (
                                    <Button
                                      key={a.id || i}
                                      onClick={() => {
                                        setDraft(a.prompt);
                                        draftRef.current?.focus();
                                      }}
                                    >
                                      {a.label}
                                    </Button>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        </Fragment>
                      );
                    })}
                    <div ref={endRef} />
                  </div>
                </ChatHistoryFrame>
                {panels.handle("composer", translate("私聊输入区高度"))}
                <div className="composer-wrap">
                  {!composer.attempt && <ForwardDraft append={text => {
                    setDraft(draft ? draft + "\n" + text : text);
                    draftRef.current?.focus();
                  }} />}
                  {allPending.map(([id, p]) => (
                    <div className="composer-reply-controls" key={p.task_id}>
                      {!messages.some(
                        (m) =>
                          m.role === "assistant" && m.task_id === p.task_id,
                      ) && (
                        <Button
                          disabled={!!busy}
                          onClick={() =>
                            void act("cancel", () => cancel(p.task_id!))
                          }
                        >
                          {translate("停止")}
                          {isGroup
                            ? agents.find(
                                (a) =>
                                  a.id ===
                                  sessions.find((s) => s.id === id)?.agent_id,
                              )?.name
                            : ""}
                          {translate("回复")}
                        </Button>
                      )}
                      {queuedMessages(p).map((q) => (
                        <div className="queued-message" key={q.task_id}>
                          <Icon name="clock" size={15} />
                          <span>
                            {
                              visibleGroupMessage(
                                messages.find((m) => m.id === q.message_id)
                                  ?.content || q.content,
                                group,
                              ).text
                            }
                          </span>
                          <button
                            disabled={!!busy || q.task_id === p.task_id}
                            onClick={() =>
                              void act("prioritize", async () => {
                                await api(
                                  `/api/chat/sessions/${id}/queued-tasks/${q.task_id}/prioritize`,
                                  workspace.id,
                                  jsonBody({}),
                                );
                                await cancel(p.task_id!);
                              })
                            }
                          >
                            {translate("优先回复")}
                          </button>
                          <button
                            disabled={
                              !!busy ||
                              !!(drafts[target] || "").trim() ||
                              files.some((f) => f.target === target)
                            }
                            title={translate(
                              "移回输入框编辑；请先处理输入框中的草稿",
                            )}
                            onClick={() =>
                              void act("edit-queued", async () => {
                                const restoreRevision =
                                  composers.get<DirectDraft>(sendKey).revision;
                                const query = new URLSearchParams({
                                  expected_status: "queued",
                                  chat_session_id: id,
                                  queue_action: "edit",
                                });
                                try {
                                  const result = await api<{
                                    cancelled_chat_message?: {
                                      chat_session_id: string;
                                      message_id: string;
                                      content: string;
                                      restore_to_input: boolean;
                                      attachments?: Attachment[];
                                    };
                                  }>(
                                    `/api/tasks/${q.task_id}/cancel?${query}`,
                                    workspace.id,
                                    {
                                      ...jsonBody({}),
                                      headers: {
                                        "X-Client-Capabilities":
                                          "chat-draft-restore-v1",
                                      },
                                    },
                                  );
                                  const restored =
                                    result.cancelled_chat_message;
                                  if (
                                    !restored?.restore_to_input ||
                                    restored.chat_session_id !== id ||
                                    restored.message_id !== q.message_id
                                  )
                                    throw Error(
                                      translate(
                                        "撤回结果待同步，请从恢复提示取回草稿。",
                                      ),
                                    );
                                  if (
                                    composers.get<DirectDraft>(sendKey)
                                      .revision !== restoreRevision ||
                                    composers.get<DirectDraft>(sendKey)
                                      .composing
                                  )
                                    throw Error(
                                      translate(
                                        "输入框已有新草稿，请从恢复提示取回待发消息。",
                                      ),
                                    );
                                  setDrafts((d) => ({
                                    ...d,
                                    [target]: [
                                      d[target],
                                      visibleGroupMessage(
                                        restored.content,
                                        group,
                                      ).text,
                                    ]
                                      .filter(Boolean)
                                      .join("\n"),
                                  }));
                                  setFiles((fs) => [
                                    ...fs,
                                    ...(restored.attachments || [])
                                      .filter(
                                        (a) => !fs.some((f) => f.id === a.id),
                                      )
                                      .map((a) => ({
                                        ...a,
                                        target,
                                        session: id,
                                        owned: false,
                                      })),
                                  ]);
                                  appliedRestores.current.add(
                                    restored.message_id,
                                  );
                                  await api(
                                    `/api/chat/sessions/${id}/draft-restores/${restored.message_id}`,
                                    workspace.id,
                                    { method: "DELETE" },
                                  );
                                  setRestores((xs) =>
                                    xs.filter(
                                      (r) => r.id !== restored.message_id,
                                    ),
                                  );
                                  notify(
                                    translate(
                                      "消息已移回输入框，修改后再发送。",
                                    ),
                                  );
                                  requestAnimationFrame(() =>
                                    document
                                      .querySelector<HTMLTextAreaElement>(
                                        ".direct-chat-room textarea",
                                      )
                                      ?.focus(),
                                  );
                                } finally {
                                  await reconcile(generation.current);
                                }
                              })
                            }
                          >
                            {translate("编辑")}
                          </button>
                          <button
                            disabled={!!busy}
                            onClick={() =>
                              void act("remove-queued", async () => {
                                const query = new URLSearchParams({
                                  expected_status: "queued",
                                  chat_session_id: id,
                                  queue_action: "remove",
                                });
                                await api(
                                  `/api/tasks/${q.task_id}/cancel?${query}`,
                                  workspace.id,
                                  jsonBody({}),
                                );
                                await reconcile(generation.current);
                              })
                            }
                          >
                            {translate("移除")}
                          </button>
                        </div>
                      ))}
                      {!!queuedMessages(p).length && (
                        <button
                          className="clear-queue"
                          disabled={!!busy}
                          onClick={() =>
                            void act("clear", async () => {
                              await api(
                                `/api/chat/sessions/${id}/queued-tasks`,
                                workspace.id,
                                { method: "DELETE" },
                              );
                              await reconcile(generation.current);
                            })
                          }
                        >
                          {translate("清空待发送队列")}
                        </button>
                      )}
                    </div>
                  ))}

                  {error && (
                    <div className="composer-error" role="alert">
                      {translate(error)}
                      <button
                        onClick={() =>
                          void reconcile(generation.current)
                            .then(() => setError(""))
                            .catch((e) => setError(errorText(e)))
                        }
                      >
                        {translate("刷新记录")}
                      </button>
                    </div>
                  )}
                  {restores.map((r) => (
                    <div className="restore-notice" key={r.id}>
                      <Icon name="edit" size={16} />
                      <span>{translate("上次取消的消息可恢复")}</span>
                      <Button
                        onClick={() =>
                          void act("restore", async () => {
                            if (!appliedRestores.current.has(r.id)) {
                              const restoredSession = sessions.find(
                                (s) => s.id === r.chat_session_id,
                              );
                              if (isGroup && restoredSession) {
                                setRecipient(restoredSession.agent_id);
                                setProjectID(restoredSession.project_id || "");
                              }
                              setDrafts((d) => ({
                                ...d,
                                [target]: [
                                  d[target],
                                  visibleGroupMessage(r.content, group).text,
                                ]
                                  .filter(Boolean)
                                  .join("\n"),
                              }));
                              setFiles((f) => [
                                ...f,
                                ...(r.attachments || [])
                                  .filter((a) => !f.some((x) => x.id === a.id))
                                  .map((a) => ({
                                    ...a,
                                    target,
                                    session: r.chat_session_id,
                                    owned: false,
                                  })),
                              ]);
                              appliedRestores.current.add(r.id);
                            }
                            await api(
                              `/api/chat/sessions/${r.chat_session_id}/draft-restores/${r.id}`,
                              workspace.id,
                              { method: "DELETE" },
                            );
                            setRestores((xs) =>
                              xs.filter((x) => x.id !== r.id),
                            );
                          })
                        }
                      >
                        {translate("恢复到输入框")}
                      </Button>
                    </div>
                  ))}
                  {composer.error && (
                    <div className="connection-banner" role="alert">
                      {composer.error}
                    </div>
                  )}
                  {unknown[target] && (
                    <div className="unknown-send" role="alert">
                      <strong>{translate("发送结果待确认")}</strong>
                      <span>
                        {translate("请先核对历史，系统不会自动重发。")}
                      </span>
                      <Button
                        onClick={() => void act("reconcile", reconcileUnknown)}
                      >
                        {translate("刷新核对")}
                      </Button>
                      <Button onClick={() => setDialog("menu")}>
                        {translate("查看会话操作")}
                      </Button>
                    </div>
                  )}
                  <AttachmentUploadProgress upload={attachmentUploads} />
                  {(currentFiles.length > 0 || uploading.includes(target)) && (
                    <div className="pending-files">
                      {currentFiles
                        .filter((f) => !inlineImageIDs(draft).has(f.id))
                        .map((f) => (
                          <span key={f.id}>
                            <Icon name="paperclip" size={14} />
                            {f.filename}
                            <small>{bytes(f.size_bytes)}</small>
                            <IconButton
                              icon="x"
                              title={translate("移除{0}", [f.filename])}
                              onClick={() =>
                                void act("remove-file", () => removeFile(f))
                              }
                            />
                          </span>
                        ))}
                      {uploading.includes(target) && (
                        <span role="status">
                          <Icon name="loader" size={14} />
                          {translate("附件上传中…")}
                        </span>
                      )}
                    </div>
                  )}
                  {isArchived ? (
                    <div className="archived-notice">
                      {translate("此会话已归档")}
                      <Button
                        onClick={() =>
                          void act("unarchive", async () => {
                            if (group) {
                              await saveGroupChange({ status: "active" });
                              return;
                            }
                            await api(
                              `/api/chat/sessions/${session!.id}/archive`,
                              workspace.id,
                              jsonBody({ archived: false }, "PATCH"),
                            );
                            await loadLists();
                          })
                        }
                      >
                        {translate("取消归档")}
                      </Button>
                    </div>
                  ) : (
                    <div
                      className="composer"
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        draftRef.current?.insertFiles(
                          Array.from(e.dataTransfer.files),
                        );
                      }}
                    >
                      <div className="composer-tools">
                        <IconButton
                          icon="smile"
                          title={translate("插入表情")}
                          onClick={() => setDialog("emoji")}
                        />
                        {isGroup && (
                          <IconButton
                            icon="at"
                            title={translate("提及群成员")}
                            onClick={() => setDialog("mention")}
                          />
                        )}
                        <ComposerMore input={uploadRef} disabled={!!composer.attempt}>
                          <button type="button" onClick={() => setDrawer(true)}>
                            <Icon name="folder" />{translate("查看项目上下文")}
                          </button>
                        </ComposerMore>
                      </div>
                      <GroupRichEditor
                        key={target}
                        ref={draftRef}
                        value={draft}
                        inputHistory={
                          validatedScope === historyKey &&
                          session?.creator_id === ctx.user.id &&
                          !composer.attempt &&
                          !uploading.length
                            ? {
                                scope: sendKey,
                                read: () =>
                                  messages
                                    .filter(
                                      (m) =>
                                        m.chat_session_id === targetID &&
                                        m.role === "user" &&
                                        (!m.message_kind ||
                                          m.message_kind === "message"),
                                    )
                                    .map((m) => m.content),
                              }
                            : undefined
                        }
                        completionContext={
                          !isArchived && validatedScope === historyKey
                            ? {
                                scope: sendKey,
                                kind: isGroup ? "group" : "direct",
                                id: targetID,
                                history: messages.slice(-12).map((m) => ({
                                  role: m.role,
                                  content: visibleGroupMessage(m.content, group)
                                    .text,
                                })),
                              }
                            : undefined
                        }
                        files={currentFiles}
                        workspace={workspace.id}
                        disabled={false}
                        attachmentsLocked={!!composer.attempt}
                        onCompositionChange={(value) =>
                          composers.composition(sendKey, value)
                        }
                        agents={
                          group
                            ? agents.filter((a) =>
                                group.agent_ids.includes(a.id),
                              )
                            : []
                        }
                        mentionsLocked={!group || !!currentFiles.length}
                        onMention={setRecipient}
                        onChange={setDraft}
                        onFiles={upload}
                        onRemove={async (f) => {
                          try {
                            await removeFile(f as PendingFile);
                          } catch (e) {
                            setError(errorText(e));
                            throw e;
                          }
                        }}
                        onSend={() => void send()}
                        placeholder={
                          allPending.length
                            ? translate("继续输入，消息将进入队列…")
                            : translate("输入消息…")
                        }
                      />
                      <div className="direct-composer-footer" data-empty={!draft.trim() && !currentFiles.length && !sending}>
                        <span>
                          {translate("Enter 发送 · Shift + Enter 换行")}
                        </span>
                        <Button
                          primary
                          icon={sending ? "loader" : "send"}
                          title={
                            allPending.length
                              ? translate("加入消息队列")
                              : translate("发送消息")
                          }
                          disabled={
                            !!composer.attempt ||
                            validatedScope !== historyKey ||
                            composer.composing ||
                            uploading.includes(target) ||
                            !!unknown[target] ||
                            (!draft.trim() && !currentFiles.length)
                          }
                          onClick={() => void send()}
                        >
                          {allPending.length
                            ? translate("排队")
                            : translate("发送")}
                        </Button>
                      </div>
                      <input
                        ref={uploadRef}
                        type="file"
                        hidden
                        multiple
                        onChange={(e) => {
                          const fs = Array.from(e.target.files || []);
                          e.target.value = "";
                          draftRef.current?.insertFiles(fs);
                        }}
                      />
                    </div>
                  )}
                </div>
              </section>
            )}
            {filesOpen && (session || group) && (
              <FileExplorer
                key={managementKey(
                  ctx.management.client.context,
                  "chat-target",
                  target,
                )}
                ctx={ctx}

                onClose={() => setFilesOpen(false)}
              />
            )}
            {vncOpen && vncAgent && (
              <>
                <ResizeHandle
                  className="vnc-resizer"
                  label={translate("远程桌面宽度")}
                  value={vncWidth}
                  min={360}
                  max={Math.max(360, innerWidth - panels.sizes.sidebar - 440)}
                  reset={600}
                  reverse
                  onChange={setVncWidth}
                />
                <RemoteDesktopSlot scope={target} />
              </>
            )}
            {drawer && panels.handle("drawer", translate("资料栏宽度"))}
            {drawer && (
              <aside className="chat-drawer">
                <div className="drawer-title">
                  <h2>
                    {isGroup ? translate("群设置") : translate("智能体信息")}
                  </h2>
                  <IconButton
                    icon="x"
                    title={translate("关闭信息抽屉")}
                    onClick={() => setDrawer(false)}
                  />
                </div>
                {isGroup ? (
                  <>
                    <nav className="group-jumps" aria-label={translate("群设置")}>
                      {[
                        ["group-roster", translate("成员")],
                        ["group-projects", translate("项目")],
                        ["group-subscriptions", translate("自动化")],
                        ["group-materials", translate("资源")],
                      ].map(([section, label]) => (
                        <button key={section} onClick={() => {
                          const target = document.getElementById(section);
                          target?.scrollIntoView({ block: "start" });
                          target?.focus({ preventScroll: true });
                        }}>{label}</button>
                      ))}
                    </nav>
                    <section className="drawer-section group-overview">
                      <h3>
                        {translate("群资料")}{" "}
                        <button
                          className="blue-text"
                          onClick={() => setDialog("manage-group")}
                        >
                          {translate("编辑")}
                        </button>
                      </h3>
                      <p>
                        {group?.description ||
                          translate("为群添加目标与协作说明")}
                      </p>
                      <small>
                        {translate(
                          "普通消息由队长接收；@ 成员可指定本条回复。",
                        )}
                      </small>
                      <small>
                        {group?.share_history === false
                          ? translate("未共享最近群消息")
                          : translate(
                              "服务端提供群记忆、近期讨论与相关历史，按预算交给成员",
                            )}
                      </small>
                    </section>
                    <section className="drawer-section" id="group-roster" tabIndex={-1}>
                      <h3>
                        {translate("智能体（")}
                        {members.length}）
                        <button
                          className="blue-text"
                          onClick={() => setDialog("manage-group")}
                        >
                          {translate("＋ 添加")}
                        </button>
                      </h3>
                      {members.map((id) => {
                        const bot = memberBots.find(b => b.id === id);
                        const a = bot || agents.find(a => a.id === id);
                        const memberButton = (
                          <button
                            className="drawer-member"
                            title={a?.name}
                            key={id}
                            disabled={
                              isArchived || bot?.unavailable ||
                              currentFiles.length > 0 ||
                              uploading.includes(target)
                            }
                            onClick={() => addressMember(id)}
                          >
                            {bot ? (
                              <OrcaAvatar name={bot.name} bot={bot.orca} workspace={workspace.id} />
                            ) : <AgentAvatar agent={a} size="small" />}
                            <span>
                              <strong>
                                {a?.name || translate("不可访问的成员")}{" "}
                                {group?.captain_id === id && (
                                  <Badge>{translate("队长")}</Badge>
                                )}
                              </strong>
                              <small>{bot?.orca ? ["Orca Bot", bot.orca.agent].filter(Boolean).join(" · ") : a?.description}</small>
                            </span>
                            <Icon name="right" size={16} />
                          </button>
                        );
                        const entry = bot?.orca;
                        return entry ? (
                          <div key={id} className="orca-roster-entry">
                            {memberButton}
                            <IconButton
                              icon={entry.settingsKey ? "settings" : "info"}
                              title={translate(entry.settingsKey ? "设置 {0}" : "查看 {0} 的资料", [entry.name])}
                              onClick={() => setBotView({ id: entry.id, edit: !!entry.settingsKey })}
                            />
                          </div>
                        ) : memberButton;
                      })}
                    </section>
                    <section className="drawer-section">
                      <h3>
                        {translate("小队（")}
                        {group?.squad_ids?.length || 0}）
                        <button
                          className="blue-text"
                          onClick={() => setDialog("manage-group")}
                        >
                          {translate("＋ 关联小队")}
                        </button>
                      </h3>
                      {group && (
                        <GroupSquads
                          ctx={ctx}
                          group={group}
                          onRefresh={loadLists}
                        />
                      )}
                      {!group?.squad_ids?.length && (
                        <p>{translate("尚未关联小队")}</p>
                      )}
                    </section>
                    <section className="drawer-section" id="group-projects" tabIndex={-1}>
                      <h3>
                        {translate("关联项目（")}
                        {group?.project_ids.length}）
                        <button
                          className="blue-text"
                          onClick={() => setDialog("manage-group")}
                        >
                          {translate("＋ 关联项目")}
                        </button>
                      </h3>
                      {group?.project_ids.map((id) => {
                        const p = projects.find((p) => p.id === id);
                        return (
                          <button
                            className="context-card"
                            key={id}
                            onClick={() => go(`/chat/system/projects/${id}`)}
                          >
                            <Avatar icon="folder" color="peach" size="small" />
                            <span>
                              <strong>
                                {p?.title || translate("不可访问的项目")}
                              </strong>
                              <small>
                                {statusText[p?.status || ""] || p?.status}
                              </small>
                            </span>
                            <Icon name="right" size={16} />
                          </button>
                        );
                      })}
                      {!group?.project_ids.length && (
                        <p>{translate("尚未关联项目")}</p>
                      )}
                    </section>
                    <section className="drawer-section" id="group-subscriptions" tabIndex={-1}>
                      <h3>{translate("群自动化")}</h3>
                      {group && (
                        <GroupAutomationSummary
                          ctx={ctx}
                          group={group}
                          onEdit={() => setAutomationsOpen(true)}
                        />
                      )}
                    </section>
                    <section className="drawer-section" id="group-materials" tabIndex={-1}>
                      <h3>{translate("群资源与项目资料")}</h3>
                      {group && (
                        <GroupResourceSummary
                          ctx={ctx}
                          group={group}
                          onEdit={() => setResourcesOpen(true)}
                          onIssue={setIssueID}
                        />
                      )}
                      {group?.project_ids.length ? (
                        group.project_ids.map((id) => (
                          <details key={id} open>
                            <summary>
                              {projects.find((p) => p.id === id)?.title ||
                                translate("项目资源")}
                            </summary>
                            <ProjectResources ctx={ctx} project={id} />
                          </details>
                        ))
                      ) : (
                        <p>{translate("关联项目后可查看项目资源。")}</p>
                      )}
                    </section>
                    <section className="drawer-section">
                      <Button
                        icon="settings"
                        onClick={() => setDialog("manage-group")}
                      >
                        {translate("编辑成员、队长与项目顺序")}
                      </Button>
                      <p className="drawer-hint">
                        {translate(
                          "由队长默认接收消息，选择成员可单独发起对话。每条消息使用选中的项目上下文，完整讨论保存在群 Issue。",
                        )}
                      </p>
                    </section>
                  </>
                ) : (
                  <>
                    <section className="drawer-section">
                      <div className="drawer-profile">
                        <AgentAvatar agent={agent} size="large" />
                        <div>
                          <h3>{agent?.name}</h3>
                          <span
                            className={`online ${runtimes.find((r) => r.id === agent?.runtime_id)?.status === "online" ? "" : "offline"}`}
                          >
                            {runtimes.find((r) => r.id === agent?.runtime_id)
                              ?.status === "online"
                              ? translate("运行时在线")
                              : translate("运行时离线")}
                          </span>
                          <p>{agent?.description}</p>
                        </div>
                      </div>
                    </section>
                    {agent && (
                      <AgentCapabilities
                        key={agent.id}
                        ctx={ctx}
                        agent={agent}
                      />
                    )}
                    <section className="drawer-section">
                      <h3>{translate("运行环境")}</h3>
                      <dl className="detail-pairs">
                        <dt>{translate("运行时")}</dt>
                        <dd>
                          {runtimes.find((r) => r.id === agent?.runtime_id)
                            ?.name || translate("未绑定")}
                        </dd>
                        <dt>{translate("模型")}</dt>
                        <dd>
                          {agent?.model || translate("使用运行时默认模型")}
                        </dd>
                        <dt>{translate("状态")}</dt>
                        <dd>
                          {statusText[agent?.status || ""] || agent?.status}
                        </dd>
                      </dl>
                    </section>
                    <section className="drawer-section">
                      <h3>{translate("当前上下文")}</h3>
                      <label className="field-label">
                        {translate("关联项目")}
                        <select
                          value={session?.project_id || ""}
                          disabled={!!busy || isArchived}
                          onChange={(e) =>
                            void act("project", async () => {
                              await api(
                                `/api/chat/sessions/${session!.id}`,
                                workspace.id,
                                jsonBody(
                                  { project_id: e.target.value || null },
                                  "PATCH",
                                ),
                              );
                              await loadLists();
                            })
                          }
                        >
                          <option value="">{translate("未关联项目")}</option>
                          {projects.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.title}
                            </option>
                          ))}
                        </select>
                      </label>
                      {session?.project_id && (
                        <ProjectResources
                          ctx={ctx}
                          project={session.project_id}
                        />
                      )}
                    </section>
                  </>
                )}
              </aside>
            )}
          </div>
        )}
      </ChatSurface>
      {automationsOpen && group && (
        <GroupAutomationsDialog
          ctx={ctx}
          group={group}
          onClose={() => setAutomationsOpen(false)}
          onSaved={loadLists}
        />
      )}
      {resourcesOpen && group && (
        <GroupResourcesDialog
          key={group.id}
          ctx={ctx}
          group={group}
          onClose={() => setResourcesOpen(false)}
          onSaved={loadLists}
        />
      )}
      {(dialog === "new" ||
        dialog === "group" ||
        dialog === "manage-group") && (
        <ChatCreateDialog
          kind={dialog}
          ctx={ctx}
          group={dialog === "manage-group" ? group : undefined}
          orcaBots={orcaChat.catalog?.bots}
          orcaGroupCreation={orcaChat.catalog?.groupCreation}
          onClose={() => setDialog(null)}
          onGroup={() => setDialog("group")}
          onOrca={orcaChat.available ? () => {
            setDialog(null);
            go("/chat/orca/new");
          } : undefined}
          onCreated={async (type, id, record) => {
            listReads.current.invalidate();
            if (record) {
              if (type === "group")
                setGroups((rows) => [
                  ...rows.filter((g) => g.id !== id),
                  record as Group,
                ]);
              else
                setSessions((rows) => [
                  ...rows.filter((s) => s.id !== id),
                  record as ChatSession,
                ]);
            }
            setDialog(null);
            go(`/chat/${type === "group" ? "groups" : "direct"}/${id}`);
            void loadLists().catch(() =>
              notify(
                translate("设置已保存，会话列表同步暂时失败，请刷新列表。"),
              ),
            );
          }}
        />
      )}
      {dialog === "menu" && (
        <Modal title={translate("会话操作")} onClose={() => setDialog(null)}>
          <div className="action-list">
            <div className="mobile-session-tools">
              <strong>{title}</strong>
              <Button
                icon="folder"
                onClick={() => {
                  setDialog(null);
                  toggleFiles();
                }}
              >
                {translate("浏览运行时文件")}
              </Button>
              {(isGroup || agent) && (
                <Button
                  icon="runtime"
                  disabled={!vncAgent}
                  onClick={() => {
                    setDialog(null);
                    toggleDesktop();
                  }}
                >
                  {translate("远程桌面")}
                </Button>
              )}
            </div>
            <Button
              icon="edit"
              onClick={() => setDialog(isGroup ? "manage-group" : "rename")}
            >
              {translate("重命名")}
              {isGroup ? translate("与群设置") : ""}
            </Button>
            {session && (
              <>
                <Button
                  icon="pin"
                  disabled={!!busy}
                  onClick={() =>
                    void act("pin", async () => {
                      await api(
                        `/api/chat/sessions/${session.id}/pin`,
                        workspace.id,
                        jsonBody({ pinned: !session.pinned }, "PATCH"),
                      );
                      await loadLists();
                      setDialog(null);
                    })
                  }
                >
                  {session.pinned
                    ? translate("取消置顶")
                    : translate("置顶会话")}
                </Button>
                <Button
                  icon="archive"
                  disabled={!!busy}
                  onClick={() =>
                    void act("archive", async () => {
                      await api(
                        `/api/chat/sessions/${session.id}/archive`,
                        workspace.id,
                        jsonBody(
                          { archived: session.status !== "archived" },
                          "PATCH",
                        ),
                      );
                      await loadLists();
                      setDialog(null);
                    })
                  }
                >
                  {isArchived ? translate("取消归档") : translate("归档会话")}
                </Button>
                {isArchived && (
                  <Button icon="trash" onClick={() => setDialog("delete")}>
                    {translate("删除会话")}
                  </Button>
                )}
              </>
            )}
            {isGroup && (
              <>
                <Button
                  icon="pin"
                  disabled={!!busy}
                  onClick={() =>
                    void act("pin", () =>
                      saveGroupChange({ pinned: !group?.pinned }),
                    )
                  }
                >
                  {group?.pinned
                    ? translate("取消置顶")
                    : translate("置顶群聊")}
                </Button>
                <Button
                  icon="archive"
                  disabled={!!busy}
                  onClick={() =>
                    void act("archive", () =>
                      saveGroupChange({
                        status: isArchived ? "active" : "archived",
                      }),
                    )
                  }
                >
                  {isArchived ? translate("取消归档") : translate("归档群聊")}
                </Button>
              </>
            )}
            {unknown[target] && (
              <Button
                onClick={() => {
                  composers.clearAttempt(sendKey);
                  setDialog(null);
                  notify(
                    translate(
                      "已解除发送限制。请确认历史中没有相同消息后再发送。",
                    ),
                  );
                }}
              >
                {translate("我已核对记录，允许重新发送")}
              </Button>
            )}
          </div>
        </Modal>
      )}
      {dialog === "rename" && session && (
        <Modal title={translate("重命名会话")} onClose={() => setDialog(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const title = String(
                new FormData(e.currentTarget).get("title"),
              ).trim();
              void act("rename", async () => {
                await api(
                  `/api/chat/sessions/${session.id}`,
                  workspace.id,
                  jsonBody({ title }, "PATCH"),
                );
                await loadLists();
                setDialog(null);
              });
            }}
          >
            <label className="field-label">
              {translate("会话名称")}
              <input
                name="title"
                defaultValue={session.title}
                required
                maxLength={100}
              />
            </label>
            <div className="modal-actions">
              <Button onClick={() => setDialog(null)}>
                {translate("取消")}
              </Button>
              <Button primary type="submit" disabled={!!busy}>
                {translate("保存")}
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {dialog === "delete" && !isGroup && (
        <Modal
          title={translate("删除已归档会话")}
          onClose={() => setDialog(null)}
        >
          <p>
            {translate(
              "将永久删除此会话的聊天记录，并停止尚未完成的回复。此操作无法撤销。",
            )}
          </p>
          <div className="modal-actions">
            <Button onClick={() => setDialog(null)}>{translate("取消")}</Button>
            <Button
              primary
              disabled={!!busy}
              onClick={() =>
                void act("delete", async () => {
                  await api(`/api/chat/sessions/${session!.id}`, workspace.id, {
                    method: "DELETE",
                  });
                  await loadLists();
                  setDialog(null);
                  go("/chat");
                })
              }
            >
              {translate("确认删除")}
            </Button>
          </div>
        </Modal>
      )}
      {dialog === "emoji" && (
        <Modal title={translate("选择表情")} onClose={() => setDialog(null)}>
          <div className="emoji-grid">
            {[
              "😀",
              "👍",
              "🎉",
              "✅",
              "🙏",
              "💡",
              "🚀",
              "👀",
              "❤️",
              "🤔",
              "👏",
              "☕",
            ].map((x) => (
              <button
                key={x}
                onClick={() => {
                  draftRef.current?.insertText(x);
                  setDialog(null);
                  draftRef.current?.focus();
                }}
              >
                {x}
              </button>
            ))}
          </div>
        </Modal>
      )}
      {dialog === "mention" && group && (
        <Modal title={translate("提及群成员")} onClose={() => setDialog(null)}>
          {group.agent_ids.map((id) => {
            const a = agents.find((a) => a.id === id);
            return (
              <button
                className="picker-row"
                key={id}
                onClick={() => {
                  setRecipient(id);
                  draftRef.current?.insertText(`@${a?.name || ""} `);
                  setDialog(null);
                  draftRef.current?.focus();
                }}
              >
                <AgentAvatar agent={a} />
                <strong>{a?.name}</strong>
                {id === group.captain_id && <Badge>{translate("队长")}</Badge>}
              </button>
            );
          })}
        </Modal>
      )}
      {logTask && (
        <Modal
          title={translate("工具调用记录")}
          wide
          onClose={() => setLogTask("")}
        >
          <div className="log-heading">
            <small>
              {logSession && sessions.find((s) => s.id === logSession)?.title}
            </small>
            <Button
              icon="refresh"
              onClick={() =>
                void loadLogs(logTask).catch((e) => setLogError(errorText(e)))
              }
            >
              {translate("刷新")}
            </Button>
          </div>
          {logError && (
            <p role="alert" className="inline-error">
              {logError}
            </p>
          )}
          <div className="task-log">
            {!logs[logTask]?.length ? (
              <p>{translate("尚无工具调用记录。")}</p>
            ) : (
              logs[logTask].map((l) => (
                <details
                  key={l.seq}
                  open={l.type === "text" || l.type === "error"}
                >
                  <summary>
                    <Badge tone={l.type === "error" ? "red" : "blue"}>
                      {l.type === "tool_use"
                        ? translate("调用工具")
                        : l.type === "tool_result"
                          ? translate("工具结果")
                          : l.type === "thinking"
                            ? translate("思考")
                            : l.type === "error"
                              ? translate("错误")
                              : translate("回复")}
                    </Badge>
                    {l.tool || ""}
                    <small>#{l.seq}</small>
                  </summary>
                  <pre>
                    {l.content ||
                      l.output ||
                      (l.input ? JSON.stringify(l.input, null, 2) : "")}
                  </pre>
                  {l.output_truncated && (
                    <small>
                      {translate("上游日志已截断，无法展开完整内容。")}
                    </small>
                  )}
                </details>
              ))
            )}
          </div>
        </Modal>
      )}
      {filePreview && (
        <FilePreview
          renderMarkdown={(text) => <MessageText text={text} />}
          file={filePreview}
          gallery={messages.flatMap(m => m.attachments || [])}
          onNavigate={setFilePreview}
          ctx={ctx}
          onClose={() => setFilePreview(null)}
        />
      )}
      {issueID && (
        <IssueDialog id={issueID} ctx={ctx} onClose={() => setIssueID("")} />
      )}
    </>
  );
}

function ProjectAccountSidebar({
  ctx,
  selected,
}: {
  ctx: AppContext;
  selected?: string;
}) {
  const [search, setSearch] = useState(""),
    [counts, setCounts] = useState<Record<string, number>>({}),
    [views, setViews] = useState<Record<string, string>>({}),
    [activity, setActivity] = useState<Record<string, string>>({});
  useEffect(() => {
    void api<Record<string, string>>("/app/project-views", ctx.workspace.id)
      .then((remote) =>
        setViews((old) => {
          const next = { ...old };
          for (const [project, at] of Object.entries(remote))
            if (
              !next[project] ||
              activityOrder(at) > activityOrder(next[project])
            )
              next[project] = at;
          return next;
        }),
      )
      .catch(() => {});
    const update = (event: Event) => {
      const detail = (event as CustomEvent<{ project: string; at: string }>)
        .detail;
      setViews((old) => ({ ...old, [detail.project]: detail.at }));
    };
    window.addEventListener("acs-project-view-updated", update);
    return () => window.removeEventListener("acs-project-view-updated", update);
  }, [ctx.workspace.id, ctx.dataVersion]);
  useEffect(() => {
    let active = true;
    for (const project of ctx.projects) {
      const query = new URLSearchParams({
        project_id: project.id,
        status: "in_review",
        limit: "1",
      });
      void api<{ total: number }>(`/api/issues?${query}`, ctx.workspace.id)
        .then((r) => {
          if (active) setCounts((c) => ({ ...c, [project.id]: r.total }));
        })
        .catch(() => {});
      void api<{ issues: { updated_at?: string | null }[] }>(
        `/api/issues?project_id=${project.id}&sort=updated_at&direction=desc&limit=1`,
        ctx.workspace.id,
      )
        .then((r) => {
          const at = r.issues[0]?.updated_at;
          if (active && at)
            setActivity((old) => ({ ...old, [project.id]: at }));
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [ctx.projects, ctx.workspace.id, ctx.dataVersion]);
  return (
    <aside className="secondary project-account-sidebar">
      <div className="project-list-top">
        <SearchBox
          value={search}
          onChange={setSearch}
          placeholder={translate("搜索项目…")}
        />
        <button className="back-title" onClick={() => ctx.go("/chat")}>
          <Icon name="left" />
          {translate("项目号")}
        </button>
      </div>
      <div className="sidebar-scroll">
        {ctx.projects
          .filter((p) => p.title.toLowerCase().includes(search.toLowerCase()))
          .map((p) => (
            <button
              className={`conversation ${selected === p.id ? "active" : ""}`}
              key={p.id}
              onClick={() => ctx.go(`/chat/system/projects/${p.id}`)}
            >
              <Avatar icon="folder" color="peach" />
              <div className="row-text">
                <strong>{p.title}</strong>
                <span>{p.description || translate("查看 Issue 动态")}</span>
              </div>
              <div className="row-meta">
                <small>{dateLabel(p.updated_at)}</small>
                {counts[p.id] > 0 && (
                  <b className="count" title={translate("待审核 Issue 数")}>
                    {counts[p.id]}
                  </b>
                )}
                {activity[p.id] &&
                  (!views[p.id] ||
                    activityOrder(activity[p.id]) >
                      activityOrder(views[p.id])) && (
                    <i
                      className="new-dot"
                      title={translate("有新的 Issue 状态或内容更新")}
                    />
                  )}
              </div>
            </button>
          ))}
        {!ctx.projects.length && (
          <p className="list-empty">{translate("工作区暂无项目")}</p>
        )}
      </div>
    </aside>
  );
}
function ProjectResources({
  ctx,
  project,
}: {
  ctx: AppContext;
  project: string;
}) {
  const [revision, setRevision] = useState(0);
  const resource = useNative<{
    resources: {
      id: string;
      label?: string;
      resource_type: string;
      resource_ref?: {
        url?: string;
        local_path?: string;
        execution_mode?: string;
        ref?: string;
        daemon_id?: string;
      };
    }[];
  }>(`/api/projects/${project}/resources`, ctx, { resources: [] }, revision);
  const rows = Array.isArray(resource.data?.resources)
      ? resource.data.resources
      : [],
    error =
      resource.error ||
      (!resource.loading && !Array.isArray(resource.data?.resources)
        ? translate("项目资源响应格式无效，请重试")
        : ""),
    loading = resource.loading;
  return (
    <div className="project-resource-list">
      {loading && !rows.length ? (
        <small>{translate("正在读取资源…")}</small>
      ) : error && !resource.hasData ? (
        <small className="reference-error">
          {translate(error)}
          <button onClick={() => setRevision((v) => v + 1)}>
            {translate("重新读取资源")}
          </button>
        </small>
      ) : rows.length ? (
        rows.map((r) => {
          const ref = r.resource_ref || {};
          let url = "";
          try {
            const candidate = new URL(ref.url || "");
            if (["https:", "http:"].includes(candidate.protocol)) {
              candidate.username = "";
              candidate.password = "";
              url = candidate.href;
            }
          } catch {}
          return (
            <div className="native-resource" key={r.id}>
              <Icon
                name={r.resource_type === "github_repo" ? "github" : "folder"}
                size={16}
              />
              <div>
                <strong>
                  {r.label ||
                    (r.resource_type === "github_repo"
                      ? translate("代码仓库")
                      : translate("本地目录"))}
                </strong>
                {ref.ref && (
                  <small>
                    {translate("分支 / 版本：")}
                    <code>{ref.ref}</code>
                  </small>
                )}
                {ref.daemon_id && (
                  <small>
                    {translate("执行节点：")}
                    {ref.daemon_id}
                  </small>
                )}
                {url ? (
                  <a href={url} target="_blank" rel="noopener noreferrer">
                    {url}
                    <Icon name="external" size={12} />
                  </a>
                ) : ref.url ? (
                  <small>
                    {ref.url.replace(/(https?:\/\/)[^/@]+:[^/@]+@/, "$1")}
                  </small>
                ) : ref.local_path ? (
                  <>
                    <code>{ref.local_path}</code>
                    <small>
                      {ref.execution_mode === "worktree"
                        ? translate("独立工作树执行")
                        : translate("在项目目录中执行")}
                    </small>
                  </>
                ) : null}
              </div>
              {ref.local_path && (
                <IconButton
                  icon="copy"
                  title={translate("复制目录路径")}
                  onClick={() =>
                    void copyText(ref.local_path!)
                      .then(() => ctx.notify(translate("已复制目录路径")))
                      .catch(() =>
                        ctx.notify(translate("复制失败，请手动选择路径。")),
                      )
                  }
                />
              )}
            </div>
          );
        })
      ) : (
        <small>{translate("此项目暂无关联资源。")}</small>
      )}
      {error && resource.hasData && (
        <small className="reference-error">
          {translate("项目资源更新失败，当前显示上次读取的信息。")}
          <button onClick={() => setRevision((v) => v + 1)}>
            {translate("重新读取资源")}
          </button>
        </small>
      )}
    </div>
  );
}

function ChatCreateDialog({
  kind,
  ctx,
  group,
  orcaBots = [],
  orcaGroupCreation,
  onClose,
  onGroup,
  onOrca,
  onCreated,
}: {
  kind: Dialog;
  ctx: AppContext;
  group?: Group;
  orcaBots?: OrcaBot[];
  orcaGroupCreation?: boolean;
  onClose: () => void;
  onGroup: () => void;
  onOrca?: () => void;
  onCreated: (
    type: "session" | "group",
    id: string,
    record?: Group | ChatSession,
  ) => Promise<void>;
}) {
  const groupMode = kind === "group" || kind === "manage-group";
  const [search, setSearch] = useState(""),
    [selected, setSelected] = useState<string[]>(
      group ? groupMemberKeys(group) : [],
    ),
    [captain, setCaptain] = useState(group?.captain_id || ""),
    [projectIDs, setProjectIDs] = useState<string[]>(group?.project_ids || []),
    [title, setTitle] = useState(group?.title || "");
  const [description, setDescription] = useState(group?.description || ""),
    [shareHistory, setShareHistory] = useState(group?.share_history !== false),
    [baseRevision, setBaseRevision] = useState(group?.revision || 0),
    [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [squads, setSquads] = useState<Squad[]>([]),
    [squadIDs, setSquadIDs] = useState<string[]>(group?.squad_ids || []);
  useEffect(() => {
    void api<Squad[]>("/api/squads", ctx.workspace.id)
      .then(setSquads)
      .catch((e) => setError(errorText(e)));
  }, [ctx.workspace.id]);
  const [projectSquads, setProjectSquads] = useState<Record<string, string[]>>(
    group?.project_squads || {},
  );
  const [mobileMembers, setMobileMembers] = useState(false);
  const selectOrca = group ? group.orca_members_enabled : orcaGroupCreation;
  const canSelectOrca = !!selectOrca && orcaBots.length > 0;
  const selectedMultica = selected.filter((id) => !isOrcaMemberKey(id));
  const [pendingLinks, setPendingLinks] = useState<{
    links: GroupLinks;
    projects: string[];
  } | null>(null);
  const linkPreview = useRef<HTMLElement>(null);
  useEffect(() => {
    if (pendingLinks) {
      linkPreview.current?.scrollIntoView({ block: "nearest" });
      linkPreview.current?.focus({ preventScroll: true });
    }
  }, [pendingLinks]);
  function applyLinks(links: GroupLinks, projects: string[]) {
    setSelected((current) => [
      ...links.agent_ids,
      ...current.filter(isOrcaMemberKey),
    ]);
    setSquadIDs(links.squad_ids);
    setProjectIDs(projects);
    setProjectSquads(links.project_squads);
    setPendingLinks(null);
  }
  async function resolveLinks(nextProjects: string[], nextSquads: string[]) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const links = await api<GroupLinks>(
        "/app/groups/links",
        ctx.workspace.id,
        jsonBody({
          project_ids: nextProjects,
          squad_ids: nextSquads,
          agent_ids: selectedMultica,
        }),
      );
      if (links.agent_ids.some((id) => !selected.includes(id)))
        setPendingLinks({ links, projects: nextProjects });
      else applyLinks(links, nextProjects);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function addSquad(id: string) {
    if (id) await resolveLinks(projectIDs, [...new Set([...squadIDs, id])]);
  }
  async function reloadSettings() {
    if (!group || busy) return;
    setBusy(true);
    try {
      const latest = await api<Group>(
        `/app/groups/${group.id}`,
        ctx.workspace.id,
      );
      setTitle(latest.title);
      setDescription(latest.description || "");
      setShareHistory(latest.share_history !== false);
      setSelected(groupMemberKeys(latest));
      setCaptain(latest.captain_id);
      setProjectIDs(latest.project_ids);
      setSquadIDs(latest.squad_ids || []);
      setProjectSquads(latest.project_squads || {});
      setBaseRevision(latest.revision || 0);
      setError("");
      setConflict(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const creating = useRef(false);
  async function create(agent?: Agent) {
    if (creating.current || busy || (groupMode && !selected.includes(captain)))
      return;
    creating.current = true;
    setBusy(true);
    setError("");
    try {
      if (groupMode) {
        // Linked squads can change while this draft is open. Resolve again
        // before saving so the server cannot silently add unseen members.
        if (projectIDs.length || squadIDs.length) {
          const links = await api<GroupLinks>(
            "/app/groups/links",
            ctx.workspace.id,
            jsonBody({
              project_ids: projectIDs,
              squad_ids: squadIDs,
              agent_ids: selectedMultica,
            }),
          );
          if (links.agent_ids.some((id) => !selected.includes(id))) {
            setPendingLinks({ links, projects: projectIDs });
            return;
          }
        }
        const data = await api<Group>(
          group ? `/app/groups/${group.id}` : "/app/groups",
          ctx.workspace.id,
          jsonBody(
            {
              title,
              description,
              share_history: shareHistory,
              ...(group ? { expected_revision: baseRevision } : {}),
              agent_ids: selectedMultica,
              ...(group?.members || selected.some(isOrcaMemberKey)
                ? { members: selected.map(memberFromKey) }
                : {}),
              captain_id: captain,
              project_ids: projectIDs,
              squad_ids: squadIDs,
            },
            group ? "PATCH" : "POST",
          ),
        );
        await onCreated("group", data.id, data);
      } else {
        const session = await api<ChatSession>(
          "/api/chat/sessions",
          ctx.workspace.id,
          jsonBody({
            agent_id: agent!.id,
            title: agent!.name,
            project_id: projectIDs[0] || null,
          }),
        );
        await onCreated("session", session.id, session);
      }
    } catch (e) {
      setError(errorText(e));
      if (e instanceof ApiError && e.status === 409) setConflict(true);
    } finally {
      creating.current = false;
      setBusy(false);
    }
  }
  const available = ctx.agents.filter(
    (a) =>
      !a.archived_at &&
      `${a.name} ${a.description}`.toLowerCase().includes(search.toLowerCase()),
  );
  const closeGroup = () => {
    if (busy) return;
    if (mobileMembers) setMobileMembers(false);
    else if (pendingLinks) setPendingLinks(null);
    else onClose();
  };
  if (groupMode)
    return (
      <Modal
        title={
          mobileMembers
            ? translate("选择群成员")
            : kind === "manage-group"
              ? translate("群设置")
              : translate("新建协作群")
        }
        onClose={closeGroup}
        wide
        className={`group-settings-modal ${mobileMembers ? "is-picking-members" : ""}`}
      >
        <div className="group-settings-body">
          <section className="group-settings-basic">
            <label className="field-label">
              {translate("群名称")}
              <input
                aria-label={translate("群名称")}
                value={title}
                maxLength={100}
                disabled={busy || !!pendingLinks}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={translate("为协作群取个名字")}
              />
            </label>
            <label className="field-label">
              {translate("群说明")}
              <small>{translate("告诉成员这个群的目标和分工")}</small>
              <textarea
                aria-label={translate("群说明")}
                value={description}
                maxLength={2000}
                rows={2}
                disabled={busy || !!pendingLinks}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={translate(
                  "例如：一起研究选题、整理资料并完成内容制作",
                )}
              />
            </label>
          </section>
          <GroupMemberPicker
            agents={[
              ...ctx.agents,
              ...orcaGroupAgents(canSelectOrca ? orcaBots : [], group?.members),
            ]}
            workspace={ctx.workspace.id}
            selection={{ agentIDs: selected, captainID: captain }}
            busy={busy || !!pendingLinks}
            mobileOpen={mobileMembers}
            onMobileOpen={setMobileMembers}
            onChange={(next) => {
              setSelected(next.agentIDs);
              setCaptain(next.captainID);
            }}
          />
          {canSelectOrca && (
            <p>
              {translate(
                "Orca Bot 的最终署名回复将归档到本群 Multica Issue，有该 Issue 查看权限的成员均可见。",
              )}
            </p>
          )}
          <details className="group-settings-links">
            <summary>
              {translate("关联小队与项目")}{" "}
              <span>
                {squadIDs.length} {translate("个小队 ·")}
                {projectIDs.length} {translate("个项目")}
              </span>
            </summary>
            <fieldset disabled={busy || !!pendingLinks}>
              <div className="field-label">
                <strong>{translate("关联小队")}</strong>
                <div>
                  {squadIDs.map((id) => (
                    <div className="project-order-row" key={id}>
                      <strong>
                        {squads.find((s) => s.id === id)?.name ||
                          translate("小队信息待刷新")}
                        {Object.values(projectSquads).some((ids) =>
                          ids.includes(id),
                        ) && <small> {translate("· 项目自动关联")}</small>}
                      </strong>
                      <button
                        disabled={
                          busy ||
                          Object.values(projectSquads).some((ids) =>
                            ids.includes(id),
                          )
                        }
                        title={
                          Object.values(projectSquads).some((ids) =>
                            ids.includes(id),
                          )
                            ? translate("请先取消项目关联")
                            : translate("取消关联会保留群成员")
                        }
                        onClick={() =>
                          setSquadIDs((old) => old.filter((x) => x !== id))
                        }
                      >
                        {translate("取消关联")}
                      </button>
                    </div>
                  ))}
                  <select
                    aria-label={translate("关联已有小队")}
                    disabled={busy || squadIDs.length >= 10}
                    value=""
                    onChange={(e) => void addSquad(e.target.value)}
                  >
                    <option value="">{translate("＋ 选择已有小队")}</option>
                    {squads
                      .filter((s) => !s.archived_at && !squadIDs.includes(s.id))
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                  </select>
                </div>
                <small>
                  {translate(
                    "关联前会展示将加入的成员；取消关联会保留群成员。",
                  )}
                </small>
              </div>
              <div className="field-label">
                <strong>{translate("关联项目（按顺序）")}</strong>
                <div className="project-picker">
                  {projectIDs.map((id, i) => (
                    <div className="project-order-row" key={id}>
                      <strong>
                        {i + 1}. {ctx.projects.find((p) => p.id === id)?.title}
                      </strong>
                      <button
                        disabled={busy || !i}
                        onClick={() =>
                          setProjectIDs((ids) => {
                            const n = [...ids];
                            [n[i - 1], n[i]] = [n[i], n[i - 1]];
                            return n;
                          })
                        }
                      >
                        {translate("上移")}
                      </button>
                      <button
                        disabled={busy || i === projectIDs.length - 1}
                        onClick={() =>
                          setProjectIDs((ids) => {
                            const next = [...ids];
                            [next[i], next[i + 1]] = [next[i + 1], next[i]];
                            return next;
                          })
                        }
                      >
                        {translate("下移")}
                      </button>
                      <button
                        disabled={busy}
                        onClick={() =>
                          void resolveLinks(
                            projectIDs.filter((x) => x !== id),
                            squadIDs,
                          )
                        }
                      >
                        {translate("移除")}
                      </button>
                    </div>
                  ))}
                  <select
                    aria-label={translate("添加关联项目")}
                    disabled={busy || projectIDs.length >= 10}
                    value=""
                    onChange={(e) => {
                      if (e.target.value)
                        void resolveLinks(
                          [...projectIDs, e.target.value],
                          squadIDs,
                        );
                    }}
                  >
                    <option value="">
                      {translate("＋ 添加项目（自动加入项目小队）")}
                    </option>
                    {ctx.projects
                      .filter((p) => !projectIDs.includes(p.id))
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <p className="group-settings-help">
                {translate(
                  "第一个项目是默认上下文；取消关联会保留已加入的群成员。",
                )}
              </p>
            </fieldset>
          </details>
          <details className="group-settings-more">
            <summary>{translate("更多设置")}</summary>
            <label className="group-history-setting">
              <input
                type="checkbox"
                checked={shareHistory}
                disabled={busy || !!pendingLinks}
                onChange={(e) => setShareHistory(e.target.checked)}
              />
              <span>
                {translate("共享最近消息与群记忆")}
                <small>
                  {translate(
                    "关闭后不自动附带近期讨论、历史摘要和固定群记忆。",
                  )}
                </small>
              </span>
            </label>
            <p className="group-settings-help">
              {translate(
                "仅控制回复时自动附带的内容，不改变群记录 Issue 的访问权限。",
              )}
            </p>
          </details>
          {pendingLinks && (
            <section
              ref={linkPreview}
              tabIndex={-1}
              className="group-link-preview"
              role="region"
              aria-label={translate("确认关联成员")}
            >
              <h3>{translate("确认加入成员")}</h3>
              <p>
                {translate("本次关联将新增")}{" "}
                {
                  pendingLinks.links.agent_ids.filter(
                    (id) => !selected.includes(id),
                  ).length
                }{" "}
                {translate(
                  "位成员，已有成员不会重复添加。若不希望加入，请先取消相关小队或项目的关联。",
                )}
              </p>
              <ul>
                {pendingLinks.links.agent_ids
                  .filter((id) => !selected.includes(id))
                  .map((id) => (
                    <li key={id}>
                      {ctx.agents.find((a) => a.id === id)?.name ||
                        translate("不可访问的成员")}
                    </li>
                  ))}
              </ul>
              <div>
                <Button onClick={() => setPendingLinks(null)}>
                  {translate("取消关联")}
                </Button>
                <Button
                  primary
                  onClick={() =>
                    applyLinks(pendingLinks.links, pendingLinks.projects)
                  }
                >
                  {translate("确认关联并加入")}
                </Button>
              </div>
            </section>
          )}
        </div>
        <div className="group-settings-actions">
          {error && (
            <p className="inline-error" role="alert">
              {translate(error)}
              {conflict && (
                <button disabled={busy} onClick={() => void reloadSettings()}>
                  {translate("重新载入群设置")}
                </button>
              )}
            </p>
          )}
          <div>
            <small>
              {selected.length} {translate("位成员 ·")}{" "}
              {captain
                ? translate("队长：{0}", [
                    ctx.agents.find((a) => a.id === captain)?.name ||
                      translate("不可访问的成员"),
                  ])
                : translate("请选择队长")}
            </small>
            <Button disabled={busy} onClick={closeGroup}>
              {translate("取消")}
            </Button>
            <Button
              primary
              disabled={
                busy ||
                !!pendingLinks ||
                !title.trim() ||
                !selected.includes(captain)
              }
              onClick={() => void create()}
            >
              {busy ? translate("保存中…") : translate("保存群设置")}
            </Button>
          </div>
        </div>
      </Modal>
    );
  return (
    <Modal title={translate("新建会话")} onClose={busy ? () => {} : onClose}>
      <div className="new-chat-types">
        <Button icon="users" onClick={onGroup}>
          {translate("创建协作群")}
        </Button>
        {onOrca && <Button icon="bot" onClick={onOrca}>{translate("新建 Orca 会话")}</Button>}
        <small>{translate("普通消息由队长接收；@ 成员可指定本条回复。")}</small>
      </div>
      <h3 className="new-direct-heading">
        {translate("选择智能体即开始私聊")}
      </h3>
      <label className="field-label">
        {translate("项目上下文（可选）")}
        <select
          value={projectIDs[0] || ""}
          onChange={(e) =>
            setProjectIDs(e.target.value ? [e.target.value] : [])
          }
        >
          <option value="">{translate("未关联项目")}</option>
          {ctx.projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
      </label>
      <SearchBox
        value={search}
        onChange={setSearch}
        placeholder={translate("搜索智能体…")}
      />
      <div className="agent-picker">
        {available.map((a) => (
          <button
            className="picker-row"
            key={a.id}
            disabled={busy}
            onClick={() => void create(a)}
          >
            <AgentAvatar agent={a} />
            <span className="picker-agent-copy">
              <strong>{a.name}</strong>
              <small>{a.description || translate("开始新的对话")}</small>
            </span>
            <Badge tone={a.status === "working" ? "blue" : "green"}>
              {statusText[a.status] || a.status}
            </Badge>
            <Icon name="right" />
          </button>
        ))}
        {!available.length && (
          <p className="list-empty">
            {translate("没有可用的智能体，请到智能体页面查看。")}
          </p>
        )}
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {translate(error)}
        </p>
      )}
    </Modal>
  );
}
