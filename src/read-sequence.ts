// A newer request starting must not discard every slower, successful read.
// Accept snapshots in completion order unless a newer snapshot already applied.
// Invalidation fences reads started before a confirmed mutation.
export function readSequence() {
  let revision = 0,
    applied = 0,
    epoch = 0;
  return {
    start: () => ({ revision: ++revision, epoch }),
    valid: (ticket: { epoch: number }) => ticket.epoch === epoch,
    accept(ticket: { revision: number; epoch: number }) {
      if (ticket.epoch !== epoch || ticket.revision <= applied) return false;
      applied = ticket.revision;
      return true;
    },
    invalidate() {
      epoch++;
    },
  };
}
