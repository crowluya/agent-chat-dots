import type { Agent, ChatMessage, ChatSession, Group, Project } from "./api.ts";
import { decodeGroupMessage } from "./chat-model.ts";
import {
  groupMemberKeys,
  groupMentionKey,
  isOrcaMemberKey,
} from "./group-members.ts";

export const WORKSPACE_PROJECT = "__workspace__";
export function groupRecipient(group: Group, selected: string) {
  return groupMemberKeys(group).includes(selected)
    ? selected
    : group.captain_id;
}
export function groupProject(group: Group, selected: string) {
  if (selected === WORKSPACE_PROJECT) return "";
  return group.project_ids.includes(selected)
    ? selected
    : group.project_ids[0] || "";
}
export function mentionedRecipient(
  text: string,
  group: Group,
  agents: Agent[],
  selected = "",
) {
  const keys = groupMemberKeys(group);
  const linked = [
    ...text.matchAll(
      /\[@[^\]\n]+\]\(mention:\/\/(agent|orca-bot)\/([a-f0-9-]{36})\)/gi,
    ),
  ]
    .map((m) => groupMentionKey(m[1], m[2]))
    .filter(
      (id) =>
        keys.includes(id) &&
        (isOrcaMemberKey(id) || agents.some((a) => a.id === id)),
    );
  const unique = [...new Set(linked)];
  if (unique.length > 1)
    throw new Error("每条消息指定一位回应成员，请移除多余的 @ 成员。");
  if (unique.length) return unique[0];
  const matches = agents.filter((agent) => {
    if (!keys.includes(agent.id)) return false;
    const prefix = `@${agent.name}`;
    return (
      text.startsWith(prefix) &&
      (!text[prefix.length] || /[\s，,:：。!！?？]/.test(text[prefix.length]))
    );
  });
  if (!matches.length) return null;
  const longest = Math.max(...matches.map((a) => a.name.length));
  const recipients = matches.filter((a) => a.name.length === longest);
  if (
    recipients.length > 1 &&
    (recipients.some((a) => isOrcaMemberKey(a.id)) ||
      !recipients.some((a) => a.id === selected))
  )
    throw new Error("群内存在同名成员，请通过 @ 按钮选择接收者。");
  return recipients.find((a) => a.id === selected)?.id || recipients[0].id;
}

export function groupMessage(input: {
  content: string;
  group: Group;
  agents: Agent[];
  projects: Project[];
  recipient: string;
  project: string;
  messages: ChatMessage[];
  sessions: ChatSession[];
}) {
  const {
    content,
    group,
    agents,
    projects,
    recipient,
    project,
    messages,
    sessions,
  } = input;
  const lanes = new Set(Object.values(group.lanes));
  const source = messages.filter((m) => lanes.has(m.chat_session_id));
  const history = [];
  let budget = 12000,
    truncated = false;
  if (group.share_history !== false) {
    const rows = source.slice(-12);
    truncated = source.length > rows.length;
    for (const message of rows.reverse()) {
      const decoded = decodeGroupMessage(message.content, group.id);
      if (message.role === "user" && !decoded.context) continue;
      const session = sessions.find((s) => s.id === message.chat_session_id);
      const agent = agents.find((a) => a.id === session?.agent_id);
      const limit = Math.min(2000, budget);
      const body = decoded.text.slice(0, limit);
      truncated ||= body.length < decoded.text.length;
      history.unshift({
        role: message.role,
        speaker: message.role === "user" ? "用户" : agent?.name || "群成员",
        agent_id:
          message.role === "assistant" ? session?.agent_id || null : null,
        project_id: session?.project_id || null,
        created_at: message.created_at,
        content: body,
      });
      budget -= body.length;
      if (!budget) {
        truncated = true;
        break;
      }
    }
  }
  const context = {
    version: 1,
    group_id: group.id,
    title: group.title,
    description: group.description || "",
    captain: group.captain_id,
    members: group.agent_ids.map((id) => ({
      id,
      name: agents.find((a) => a.id === id)?.name || id,
    })),
    squads: group.squad_ids || [],
    projects: group.project_ids.map((id) => ({
      id,
      title: projects.find((p) => p.id === id)?.title || id,
    })),
    recipient,
    active_project: project || null,
    recipient_role: recipient === group.captain_id ? "captain" : "member",
    coordination:
      recipient === group.captain_id
        ? "由你作为队长回复用户。按用户需求协调已有成员；仅在已获授权且实际具备工具时派发，并汇总真实结果，不伪造其他成员的发言或执行。"
        : "本条消息指定由你回复。参考最近群消息与当前项目，仅报告自己的真实进展，不代替其他成员发言。",
    history,
    history_truncated: truncated,
    history_scope: "最近可读取的群消息，不是完整历史或工具日志",
  };
  return `<agent-chat-group-context>\n${JSON.stringify(context)}\n</agent-chat-group-context>\n\n${content}`;
}
