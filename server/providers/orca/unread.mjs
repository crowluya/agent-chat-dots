const HISTORY_LIMIT = 200;
const ACTIVE_SCAN_INTERVAL = 9000;

export const validUnreadId = (id) =>
  typeof id === "string" && id.length > 0 && id.length <= 768;

const emptyRoom = { ids: [], count: 0, revision: 0 };
const asSummary = (state) =>
  state
    ? {
        ids: state.pending,
        count: state.incomplete && state.pending.length ? null : state.pending.length,
        revision: state.revision,
      }
    : emptyRoom;

export class OrcaUnread {
  constructor(state, discover, sample, subscribe) {
    this.state = state;
    this.discover = discover;
    this.sample = sample;
    this.subscribe = subscribe;
    this.scans = new Map();
    this.readListeners = new Map();
  }

  db() {
    if (this.database) return this.database;
    const db = this.state();
    db.exec(`CREATE TABLE IF NOT EXISTS orca_unread (
      scope TEXT NOT NULL, room TEXT NOT NULL, state TEXT NOT NULL,
      PRIMARY KEY (scope, room)
    )`);
    return (this.database = db);
  }

  stored(scope, room) {
    const row = this.db()
      .prepare("SELECT state FROM orca_unread WHERE scope = ? AND room = ?")
      .get(scope, room);
    return row ? JSON.parse(row.state) : null;
  }

  save(scope, room, state) {
    this.db()
      .prepare(`INSERT INTO orca_unread VALUES (?, ?, ?)
        ON CONFLICT(scope, room) DO UPDATE SET state = excluded.state`)
      .run(scope, room, JSON.stringify(state));
  }

  observe(scope, room, sample) {
    const current = this.stored(scope, room);
    const matching = current?.source === sample.source;
    const known = matching ? new Map(current.known) : new Map();
    const floor = Math.max(sample.floor, matching ? current.floor : 0);
    const incoming = [];
    for (const [id, sequence] of sample.entries) {
      if (!validUnreadId(id) || !Number.isSafeInteger(sequence) || sequence < floor) continue;
      if (matching && !known.has(id)) incoming.push(id);
      known.set(id, sequence);
    }
    const pending = [...(matching ? current.pending : []), ...incoming];
    const incomplete =
      (matching && current.incomplete) ||
      pending.length > HISTORY_LIMIT ||
      (matching && incoming.length > 0 && sample.floor > current.head + 1);
    const state = {
      source: sample.source,
      head: Math.max(sample.head, matching ? current.head : 0),
      floor,
      known: [...known].filter(([, sequence]) => sequence >= floor),
      pending: pending.slice(-HISTORY_LIMIT),
      incomplete: Boolean(incomplete && pending.length),
      revision: current?.revision || 0,
    };
    if (
      !current ||
      JSON.stringify(state.pending) !== JSON.stringify(current.pending) ||
      state.incomplete !== current.incomplete
    ) state.revision++;
    if (JSON.stringify(state) !== JSON.stringify(current)) this.save(scope, room, state);
    return asSummary(state);
  }

  read(scope, room, ids) {
    const current = this.stored(scope, room);
    if (!current) return emptyRoom;
    const seen = new Set(ids);
    const pending = current.pending.filter((id) => !seen.has(id));
    if (pending.length === current.pending.length) return asSummary(current);
    const state = {
      ...current,
      pending,
      incomplete: Boolean(pending.length && current.incomplete),
      revision: current.revision + 1,
    };
    this.save(scope, room, state);
    for (const notify of this.readListeners.get(scope) || []) notify(room, asSummary(state));
    return asSummary(state);
  }

  scan(grant) {
    const scope = JSON.stringify([grant.userId, grant.workspaceId]);
    const active = this.scans.get(scope);
    if (active) return active;
    const work = this.scanScope(grant, scope).finally(() => this.scans.delete(scope));
    this.scans.set(scope, work);
    return work;
  }

  async scanScope(grant, scope) {
    const { targets, runtimeId } = await this.discover(grant);
    const rows = await Promise.all(
      Array.from({ length: Math.min(4, targets.length) }, async (_, worker) => {
        const entries = [];
        for (let index = worker; index < targets.length; index += 4) {
          const target = targets[index];
          const room = target.kind + "/" + target.id;
          const sample = await this.sample(grant, target, runtimeId).catch(() => null);
          entries.push([
            room,
            sample ? this.observe(scope, room, sample) : asSummary(this.stored(scope, room)),
          ]);
        }
        return entries;
      }),
    );
    return { runtimeId, rooms: Object.fromEntries(rows.flat()) };
  }

  async listen(grant, signal, emit, reject) {
    const scope = JSON.stringify([grant.userId, grant.workspaceId]);
    let summary = await this.scan(grant);
    if (signal.aborted) return;
    let busy = false;
    let timer;
    const publishRead = (room, value) => {
      if (signal.aborted || !Object.hasOwn(summary.rooms, room)) return;
      summary = { ...summary, rooms: { ...summary.rooms, [room]: value } };
      emit(summary.rooms);
    };
    let readers = this.readListeners.get(scope);
    if (!readers) this.readListeners.set(scope, (readers = new Set()));
    readers.add(publishRead);

    const schedule = (delay) => {
      if (signal.aborted) return;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (busy || signal.aborted) return;
        busy = true;
        try {
          const latest = await this.scan(grant);
          if (signal.aborted) return;
          // A read can race with the scan of another room. Publish the committed state.
          for (const room of Object.keys(latest.rooms)) {
            latest.rooms[room] = asSummary(this.stored(scope, room));
          }
          summary = latest;
          emit(summary.rooms);
        } catch (error) {
          if (!signal.aborted && error.status === 403) reject(error);
        } finally {
          busy = false;
          schedule(ACTIVE_SCAN_INTERVAL);
        }
      }, delay);
    };
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      readers.delete(publishRead);
      if (!readers.size) this.readListeners.delete(scope);
    }, { once: true });
    emit(summary.rooms);
    schedule(ACTIVE_SCAN_INTERVAL);
    this.subscribe?.(summary.runtimeId, signal, () => schedule(250));
  }
}
