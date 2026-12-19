import { createHash } from "node:crypto";
// Automatically delivered receipts belong only in one-to-one conversations.
// Keep legacy group records intact but exclude them before deduplication and paging.
export const directRoomSQL =
  "(room GLOB 'direct/*' OR room GLOB 'orca/bot/*' OR room GLOB 'orca/direct/*')";
export const resultRoomPattern =
  /^(?:direct\/[a-f0-9-]{36}|orca\/(?:bot|direct)\/[a-f0-9]{32})$/;
const refPattern = /^(?:[a-f0-9-]{36}|[A-Z][A-Z0-9]{1,12}-[1-9]\d*)$/;
const fail = () => {
  throw Object.assign(Error("无效的任务回传参数"), { status: 400 });
};
const defaults = {
  success: true,
  failure: true,
  files: true,
  progress: false,
  desktop: false,
};
export function resultKind(status) {
  if (["done", "in_review", "complete", "completed"].includes(status))
    return "success";
  if (
    [
      "blocked",
      "failed",
      "usageLimited",
      "budgetLimited",
      "cancelled",
    ].includes(status)
  )
    return "failure";
  return "progress";
}
export class ResultFeed {
  constructor(db) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS result_watches(scope TEXT,room TEXT,issue TEXT, state TEXT,PRIMARY KEY(scope,room,issue));
 CREATE TABLE IF NOT EXISTS result_preferences(scope TEXT,room TEXT,data TEXT,PRIMARY KEY(scope,room));
 CREATE TABLE IF NOT EXISTS result_events(id INTEGER PRIMARY KEY AUTOINCREMENT,scope TEXT,room TEXT,issue TEXT,data TEXT,seen INTEGER DEFAULT 0);
 CREATE INDEX IF NOT EXISTS result_scope ON result_events(scope,room,id);`);

    this.flights = new Map();
  }
  close() {
    this.closed = true;
  }
  prefs(scope, room) {
    return {
      ...defaults,
      ...JSON.parse(
        this.db
          .prepare(
            "SELECT data FROM result_preferences WHERE scope=? AND room=?",
          )
          .get(scope, room)?.data || "{}",
      ),
    };
  }
  async update(scope, auth, input) {
    const { room, action, ref } = input;
    if (typeof room !== "string" || !resultRoomPattern.test(room)) fail();
    if (action === "read") {
      if (!Number.isSafeInteger(input.id)) fail();
      this.db
        .prepare(
          "UPDATE result_events SET seen=1 WHERE scope=? AND room=? AND id<=?",
        )
        .run(scope, room, input.id);
    } else if (action === "settings") {
      const settings = this.prefs(scope, room);
      for (const key of Object.keys(defaults))
        if (typeof input.settings?.[key] === "boolean")
          settings[key] = input.settings[key];
      this.db
        .prepare("INSERT OR REPLACE INTO result_preferences VALUES(?,?,?)")
        .run(scope, room, JSON.stringify(settings));
    } else if (action === "bind") {
      if (typeof ref !== "string" || !refPattern.test(ref)) fail();
      const issue = await auth.read("/api/issues/" + ref);
      if (
        !issue?.id ||
        !refPattern.test(issue.id) ||
        issue.workspace_id !== auth.workspace ||
        ![issue.id, issue.identifier].includes(ref)
      )
        fail();
      if(this.closed||!auth.valid())return;
      if (input.auto) {
        const delta = Date.parse(input.at) - Date.parse(issue.created_at);
        if (
          !(delta >= -60000 && delta < 900000) ||
          issue.creator_type !== "agent" ||
          (input.agent && issue.creator_id !== input.agent)
        )
          return;
      }
      const existing = this.db
        .prepare(`SELECT room FROM result_watches WHERE scope=? AND ${directRoomSQL} AND issue=?`)
        .get(scope, issue.id);
      if (input.auto && existing) return;
      if (!input.auto)
        this.db
          .prepare(
            "DELETE FROM result_watches WHERE scope=? AND room=? AND issue=? AND json_extract(state,'$.off')=1",
          )
          .run(scope, room, issue.id);
      this.db
        .prepare("INSERT OR IGNORE INTO result_watches VALUES(?,?,?,?)")
        .run(scope, room, issue.id, "{}");
    } else if (action === "goal" && /^orca\/(bot|direct)\//.test(room)) {
      this.db
        .prepare("INSERT OR IGNORE INTO result_watches VALUES(?,?,?,?)")
        .run(scope, room, "goal", "{}");
    } else if (action === "unbind" && typeof ref === "string") {
      this.db
        .prepare(
          "UPDATE result_watches SET state='{\"off\":true}' WHERE scope=? AND room=? AND issue=?",
        )
        .run(scope, room, ref);
    } else fail();
  }
  sync(scope, auth) {
    if (this.flights.has(scope)) return this.flights.get(scope);
    const flight = this.refresh(scope, auth).finally(() =>
      this.flights.delete(scope),
    );
    this.flights.set(scope, flight);
    return flight;
  }
  async refresh(scope, auth) {
    const watches = this.db
      .prepare(`SELECT * FROM result_watches WHERE scope=? AND ${directRoomSQL}`)
      .all(scope);
    // Resolve titles with the same authorized read, including for old events.
    const allowed = new Map();
    const reads = new Map();
    function read(path) {
      if (!reads.has(path)) reads.set(path, auth.read(path));
      return reads.get(path);
    }
    const worker = async () => {
      while (watches.length && !this.closed && auth.valid()) {
        const { room, issue, state } = watches.shift();
        const old = JSON.parse(state);
        if (old.off) continue;
        try {
          const goal = issue === "goal";
          const row = goal
            ? (await auth.goal(room)).goal
            : await read("/api/issues/" + issue);
          if (
            !goal &&
            (row?.id !== issue || row.workspace_id !== auth.workspace)
          )
            continue;
          let status = row?.status || "";
          if (
            !goal &&
            status === "in_progress" &&
            row.assignee_type === "agent" &&
            /^[a-f0-9-]{36}$/.test(row.assignee_id)
          ) {
            const tasks = await read(
              "/api/agents/" + row.assignee_id + "/tasks?limit=50",
            ).catch(() => []);
            const latest =
              Array.isArray(tasks) && tasks.find((t) => t.issue_id === issue);
            if (
              latest?.status === "failed" &&
              Date.parse(latest.created_at) >= Date.parse(row.updated_at)
            )
              status = "failed";
          }
          const kind = resultKind(status);
          let comment;
          const revision = JSON.stringify([
            row?.revision,
            row?.last_activity_at,
            row?.updated_at,
            status,
          ]);
          if (
            !goal &&
            row?.last_activity_at &&
            old.revision === revision &&
            old.progress === this.prefs(scope, room).progress &&
            Date.now() - old.checked < 120000
          ) {
            allowed.set(room + ":" + issue, row?.title);
            continue;
          }
          if (
            !goal &&
            status &&
            (kind !== "progress" || this.prefs(scope, room).progress)
          ) {
            const comments = await read(
              "/api/issues/" + issue + "/comments?recent=10",
            );
            if (!Array.isArray(comments)) continue;
            const candidates = comments
              .filter(
                (c) =>
                  c.author_type === "agent" &&
                  (!row.assignee_id ||
                    row.assignee_type !== "agent" ||
                    c.author_id === row.assignee_id) &&
                  (!old.since || Date.parse(c.created_at) >= old.since),
              )
              .sort(
                (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
              );
            // A review follow-up must not displace the actual deliverable.
            comment =
              (kind === "success" &&
                candidates.find((c) => c.attachments?.length)) ||
              candidates.find((c) =>
                c.content?.includes("mention://member/" + auth.user),
              ) ||
              candidates[0];
          }
          if (this.closed || !auth.valid()) return;
          allowed.set(room + ":" + issue, row?.title);
          const signature = JSON.stringify([
            kind,
            kind === "success" ? "" : status,
            kind === "progress" ? comment?.id : null,
            goal
              ? createHash("sha256")
                  .update(row?.objective || "")
                  .digest("hex")
              : null,
          ]);

          const files =
            comment?.attachments
              ?.map((f) => f.id)
              .sort()
              .join(",") || "";
          const same = signature === old.signature;
          const enrich =
            same &&
            kind !== "progress" &&
            ((!old.comment && comment?.id) || (files && files !== old.files));
          const since =
            kind === "progress" && old.kind && old.kind !== "progress"
              ? Date.parse(row?.updated_at) || 0
              : old.since;
          if (
            same &&
            !enrich &&
            old.revision === revision &&
            old.progress === this.prefs(scope, room).progress &&
            !row?.last_activity_at
          )
            continue;
          const next = JSON.stringify({
            signature,
            status,
            kind,
            since,
            revision,
            checked: Date.now(),
            progress: this.prefs(scope, room).progress,
            label: row?.identifier,
            comment: same && !enrich ? old.comment : comment?.id,
            files: same && !enrich ? old.files : files,
          });
          // Commit the cursor and receipt together so a failed insert is retriable.
          this.db.exec("SAVEPOINT result_write");
          try {
            const updated = this.db
              .prepare(
                "UPDATE result_watches SET state=? WHERE scope=? AND room=? AND issue=? AND state=?",
              )
              .run(next, scope, room, issue, state).changes;
            if (updated && status && this.prefs(scope, room)[kind]) {
              const data = {
                status,
                kind,
                at: new Date().toISOString(),
                label: goal ? "Orca 目标" : row.identifier,
                agent: comment?.author_id || row.assignee_id,
                comment: comment?.id,
              };
              if (!same)
                this.db
                  .prepare(
                    "INSERT INTO result_events(scope,room,issue,data) VALUES(?,?,?,?)",
                  )
                  .run(scope, room, issue, JSON.stringify(data));
              else if (enrich || (kind === "success" && status !== old.status))
                this.db
                  .prepare(
                    "UPDATE result_events SET data=json_patch(data,?),seen=CASE WHEN ? THEN 0 ELSE seen END WHERE id=(SELECT max(id) FROM result_events WHERE scope=? AND room=? AND issue=?) AND json_extract(data,'$.kind')=?",
                  )
                  .run(
                    JSON.stringify(
                      enrich
                        ? {
                            comment: comment.id,
                            agent: comment.author_id,
                            status,
                            files,
                          }
                        : { status },
                    ),
                    enrich ? 1 : 0,
                    scope,
                    room,
                    issue,
                    kind,
                  );
            }
            this.db.exec("RELEASE result_write");
          } catch (error) {
            this.db.exec("ROLLBACK TO result_write; RELEASE result_write");
            throw error;
          }
        } catch {
          /* A temporary failure must not advance this watch. */
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    return allowed;
  }
  async handle(scope, auth, input) {

    if (input) await this.update(scope, auth, input);
    if (input && this.flights.has(scope)) await this.flights.get(scope);
    const allowed = await this.sync(scope, auth);
    if (!auth.valid()) throw Object.assign(Error("会话失效"), { status: 401 });
    const settings = Object.fromEntries(
      this.db
        .prepare(`SELECT * FROM result_preferences WHERE scope=? AND ${directRoomSQL}`)
        .all(scope)
        .map((r) => [r.room, JSON.parse(r.data)]),
    );
    const visible = (r) => allowed.has(r.room + ":" + r.issue);
    const watches = this.db
      .prepare(
        `SELECT room,issue,json_extract(state,'$.label') AS label FROM result_watches WHERE scope=? AND ${directRoomSQL}`,
      )
      .all(scope)
      .filter(visible);
    const events = this.db
      .prepare(
        `SELECT * FROM result_events WHERE scope=? AND ${directRoomSQL} ORDER BY id DESC LIMIT 300`,
      )
      .all(scope)
      .filter(visible)
      .reverse()
      .map(({ room, issue, id, seen, data }) => ({
        room,
        issue,
        id,
        seen,
        ...JSON.parse(data),
        title: allowed.get(room + ":" + issue),
      }));
    return { events, watches, settings };
  }
}
