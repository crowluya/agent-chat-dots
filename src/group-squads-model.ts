// Partial directory responses must not erase a previously loaded roster after
// a transient read error. Revoked access and missing squads always clear it.
export type SquadDetail = {
  id: string;
  name?: string;
  description?: string;
  instructions?: string;
  leader_id?: string;
  archived_at?: string;
  error?: string;
  error_status?: number;
  stale?: boolean;
  members?: { member_id: string; member_type: string; role?: string }[];
};
export type SquadRead = {
  squads: SquadDetail[];
  project_squads: Record<string, string[]>;
};
export function reconcileSquads(
  previous: SquadRead,
  incoming: SquadRead,
): SquadRead {
  return {
    ...incoming,
    squads: incoming.squads.map((s) => {
      const old = previous.squads.find((p) => p.id === s.id);
      return s.error &&
        (s.error_status === 0 || (s.error_status || 0) >= 500) &&
        old?.members &&
        (!old.error || old.stale)
        ? { ...old, error: s.error, error_status: s.error_status, stale: true }
        : s;
    }),
  };
}
