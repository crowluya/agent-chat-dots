import type { Agent } from "./api";

export const GROUP_MEMBER_LIMIT = 30;
export type MemberSelection = { agentIDs: string[]; captainID: string };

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
