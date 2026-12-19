import type { Agent, Group, GroupMember } from "./api.ts";
import type { OrcaBot } from "./orca-chat-model.ts";

export const GROUP_MEMBER_LIMIT = 30;
export type MemberSelection = { agentIDs: string[]; captainID: string };
export type GroupAgent = Agent & { orca?: OrcaBot; unavailable?: boolean };
const orcaPrefix = "orca:bot:";
export const isOrcaMemberKey = (id?: string) => !!id?.startsWith(orcaPrefix);
export const memberFromKey = (key: string): GroupMember =>
  isOrcaMemberKey(key)
    ? { key, source: "orca", native_id: key.slice(orcaPrefix.length) }
    : { key, source: "multica", native_id: key };
export const groupMemberKeys = (group: Group) =>
  group.members?.map((member) => member.key) ?? group.agent_ids;
export const groupMentionTarget = (key: string) => {
  const member = memberFromKey(key);
  return `mention://${member.source === "orca" ? "orca-bot" : "agent"}/${member.native_id}`;
};
export const groupMentionKey = (kind: string, id: string) =>
  kind.toLowerCase() === "orca-bot" ? orcaPrefix + id.toLowerCase() : id;

export function orcaGroupAgents(
  bots: OrcaBot[],
  existing: GroupMember[] = [],
): GroupAgent[] {
  const known = new Map(
    existing
      .filter((member) => member.source === "orca")
      .map((member) => [member.native_id, member.name || "Orca Bot"]),
  );
  for (const bot of bots) known.set(bot.id, bot.name);
  return [...known].map(([id, name]) => {
    const bot = bots.find((entry) => entry.id === id);
    return {
      id: orcaPrefix + id,
      name,
      model: "Orca Bot",
      description: "",
      runtime_id: "",
      status: bot?.paused ? "paused" : bot ? "active" : "unavailable",
      orca: bot,
      unavailable: !bot,
    };
  });
}

// Removing the captain leaves an explicit choice for the user, never a silent
// reassignment. Only the first member of an empty group becomes captain.
export function toggleGroupMember(
  selection: MemberSelection,
  id: string,
): MemberSelection {
  if (selection.agentIDs.includes(id))
    return {
      agentIDs: selection.agentIDs.filter((member) => member !== id),
      captainID: selection.captainID === id ? "" : selection.captainID,
    };
  if (selection.agentIDs.length >= GROUP_MEMBER_LIMIT) return selection;
  return {
    agentIDs: [...selection.agentIDs, id],
    captainID: selection.agentIDs.length ? selection.captainID : id,
  };
}

export function searchGroupAgents(agents: Agent[], query: string): Agent[] {
  const term = query.trim().toLocaleLowerCase();
  return agents.filter(
    (agent) =>
      !agent.archived_at &&
      `${agent.name} ${agent.description || ""} ${agent.model || ""}`
        .toLocaleLowerCase()
        .includes(term),
  );
}
