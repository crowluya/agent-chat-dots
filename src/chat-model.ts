import { t as translate } from "./i18n.ts";
import { activityOrder, type ChatSession, type Group } from "./api.ts";
export type ConversationActivity = {
  kind: "direct" | "group" | "system";
  id: string;
  title: string;
  summary: string;
  at: string;
  unread?: number;
  badge?: number;
  pinned?: boolean;
  unavailable?: boolean;
};
export function visibleGroupContent(content: string) {
  const match = content.match(
    /^<agent-chat-group-context>\n[^\n]+\n<\/agent-chat-group-context>\n\n([\s\S]*)$/,
  );
  return match
    ? match[1]
    : content.startsWith("<agent-chat-group-context>\n")
      ? translate("群消息已发送")
      : content;
}
export function conversationActivities(
  sessions: ChatSession[],
  groups: Group[],
  systems: ConversationActivity[],
  archived = false,
): ConversationActivity[] {
  const laneIDs = new Set(groups.flatMap((g) => Object.values(g.lanes)));
  const rows: ConversationActivity[] = sessions
    .filter(
      (s) =>
        !laneIDs.has(s.id) && s.status === (archived ? "archived" : "active"),
    )
    .map((s) => ({
      kind: "direct",
      id: s.id,
      title: s.title,
      summary: s.last_message?.failure_reason
        ? translate("执行失败")
        : messagePreview(s.last_message?.content || translate("还没有消息")),
      at: s.last_message?.created_at || s.updated_at,
      unread: s.unread_count,
      pinned: s.pinned,
    }));
  for (const g of groups.filter(
    (g) => (g.status === "archived") === archived,
  )) {
    const lanes = sessions.filter((s) => Object.values(g.lanes).includes(s.id));
    const latest = lanes
      .filter((s) => s.last_message)
      .sort((a, b) =>
        activityOrder(b.last_message!.created_at).localeCompare(
          activityOrder(a.last_message!.created_at),
        ),
      )[0];
    rows.push({
      kind: "group",
      id: g.id,
      title: g.title,
      summary: g.last_message
        ? messagePreview(g.last_message.content)
        : latest?.last_message?.failure_reason
          ? translate("执行失败")
          : latest?.last_message
            ? messagePreview(latest.last_message.content)
            : translate("{0} 个智能体 · 还没有消息", [g.members?.length ?? g.agent_ids.length]),
      at:
        g.last_message?.created_at ||
        latest?.last_message?.created_at ||
        g.updated_at,
      unread: g.unread_count ?? lanes.reduce((n, s) => n + s.unread_count, 0),
      pinned: g.pinned,
    });
  }
  if (!archived) {
    rows.push(
      ...systems.map((row) => ({ ...row, title: translate(row.title) })),
    );
  }
  return rows.sort(
    (a, b) =>
      Number(!!b.pinned) - Number(!!a.pinned) ||
      activityOrder(b.at).localeCompare(activityOrder(a.at)) ||
      `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`),
  );
}
export function issueReferences(text: string, limit = 3): string[] {
  const plain = text
    .replace(/```[\s\S]*?(?:```|$)/g, "")
    .replace(/~~~[\s\S]*?(?:~~~|$)/g, "")
    .replace(/`[^`]*`/g, "");
  const aliases = new Map(
    [
      ...plain.matchAll(
        /\[([A-Z][A-Z0-9]{1,12}-[1-9]\d*)\]\(mention:\/\/issue\/([a-f0-9-]{36})\)/g,
      ),
    ].map((match) => [match[1], match[2]]),
  );
  return [
    ...new Set(
      [
        ...plain.matchAll(
          /mention:\/\/issue\/([a-f0-9-]{36})|\b([A-Z][A-Z0-9]{1,12}-[1-9]\d*)\b/g,
        ),
      ].map((m) => m[1] || aliases.get(m[2]) || m[2]),
    ),
  ].slice(0, Math.min(100, Math.max(0, limit)));
}
export interface PullRequest {
  id: string;
  provider: string;
  number: number;
  title: string;
  state: string;
  html_url: string;
  branch?: string;
  repo_owner: string;
  repo_name: string;
  author_login?: string;
  merged_at?: string;
  snapshot_available?: boolean;
  snapshot_stale?: boolean;
  snapshot_fetched_at?: string;
  checks_rollup?: string | null;
  checks_conclusion?: string | null;
  checks_total?: number;
  checks_passed?: number;
  checks_failed?: number;
  checks_running?: number;
  additions?: number;
  deletions?: number;
  changed_files?: number;
}
export function prChecks(pr: PullRequest) {
  if (pr.snapshot_stale) return translate("CI 快照已过期");
  if (pr.provider === "github" && !pr.snapshot_available)
    return translate("CI 状态未知");
  if (pr.provider === "github" && pr.checks_rollup == null)
    return translate("当前快照暂无检查");
  const value =
    pr.provider === "github" ? pr.checks_rollup : pr.checks_conclusion;
  return (
    (
      {
        success: translate("CI 通过"),
        passed: translate("CI 通过"),
        failure: translate("CI 失败"),
        failed: translate("CI 失败"),
        error: translate("CI 异常"),
        pending: translate("CI 进行中"),
        expected: translate("等待 CI"),
      } as Record<string, string>
    )[value || ""] || translate("CI 状态未知")
  );
}
export function safeWebURL(value: string) {
  try {
    const u = new URL(value);
    return ["https:", "http:"].includes(u.protocol) &&
      !u.username &&
      !u.password
      ? u.href
      : null;
  } catch {
    return null;
  }
}

export interface GroupMessageContext {
  version: 1;
  group_id: string;
  title: string;
  members: { id: string; name: string }[];
  projects: { id: string; title: string }[];
  recipient: string;
  active_project: string | null;
  captain?: string;
  description?: string;
  history?: { role: string; speaker: string; content: string }[];
  history_truncated?: boolean;
}
export function decodeGroupMessage(
  content: string,
  groupID?: string,
): { text: string; context: GroupMessageContext | null } {
  const plain = { text: content, context: null };
  if (!groupID) return plain;
  const match = content.match(
    /^<agent-chat-group-context>\n([^\n]+)\n<\/agent-chat-group-context>\n\n([\s\S]*)$/,
  );
  if (!match) return plain;
  try {
    const c = JSON.parse(match[1]);
    if (
      c.version !== 1 ||
      c.group_id !== groupID ||
      typeof c.recipient !== "string" ||
      !Array.isArray(c.members) ||
      !Array.isArray(c.projects) ||
      !c.members.every(
        (m: unknown) =>
          m &&
          typeof m === "object" &&
          typeof (m as Record<string, unknown>).id === "string" &&
          typeof (m as Record<string, unknown>).name === "string",
      ) ||
      !c.projects.every(
        (p: unknown) =>
          p &&
          typeof p === "object" &&
          typeof (p as Record<string, unknown>).id === "string" &&
          typeof (p as Record<string, unknown>).title === "string",
      )
    )
      return plain;
    return { text: match[2], context: c };
  } catch {
    return plain;
  }
}
export function messagePreview(content: string) {
  return visibleGroupContent(content)
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}
