import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync, backup } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import {
  scopeIdentity,
  roomIdentity,
  nativeEntryIdentity,
  ownsRoom,
} from "./connection-identity.mjs";

const archive = "group-conversations.sqlite";
const manifest = "management-storage-binding.json";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const optional = (file) =>
  fs.readFile(file).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
const exists = (file) =>
  fs
    .stat(file)
    .then((s) => s.isFile())
    .catch((error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
async function fingerprint(dir) {
  const groups = await optional(path.join(dir, "groups.json"));
  const key = await optional(path.join(dir, archive + ".key"));
  const digest = createHash("sha256").update(
    JSON.stringify([groups?.toString() || null, key ? hash(key) : null]),
  );
  if (await exists(path.join(dir, archive))) {
    const db = new DatabaseSync(path.join(dir, archive), { readOnly: true });
    try {
      for (const { name, sql } of db
        .prepare(
          "SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name",
        )
        .all()) {
        digest.update(JSON.stringify([name, sql]));
        for (const row of db
          .prepare(
            `SELECT * FROM "${name.replaceAll('"', '""')}" ORDER BY rowid`,
          )
          .iterate())
          digest.update(JSON.stringify(row));
      }
    } finally {
      db.close();
    }
  }
  return digest.digest("hex");
}

// Offline and explicit: the operator asserts the original connection. Sources
// remain intact as the backup; a new destination is published only on success.
export async function bindManagementStorage({ source, target, connectionId }) {
  if (
    !source ||
    !target ||
    typeof connectionId !== "string" ||
    !connectionId ||
    connectionId.length > 512
  )
    throw Error("Source, new target and original connection ID are required");
  source = path.resolve(source);
  target = path.resolve(target);
  if (source === target || target.startsWith(source + path.sep))
    throw Error(
      "Use a separate destination; never migrate the live store in place",
    );
  if (
    !(await fs.stat(source)).isDirectory() ||
    (!(await exists(path.join(source, "groups.json"))) &&
      !(await exists(path.join(source, archive))))
  )
    throw Error("Source must contain an offline group store");
  const sourceHash = await fingerprint(source);
  const prior = await optional(path.join(target, manifest));
  if (prior) {
    const saved = JSON.parse(prior);
    if (
      saved.sourceHash !== sourceHash ||
      saved.connectionId !== connectionId ||
      saved.outputHash !== (await fingerprint(target))
    )
      throw Error(
        "Source, binding or destination has changed; use a new destination",
      );
    return { ...saved.report, alreadyBound: true };
  }
  try {
    await fs.stat(target);
    throw Error("Target already exists; use a new directory");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const raw = await optional(path.join(source, "groups.json"));
  const groups = raw ? JSON.parse(raw) : { schema: 1, scopes: {}, views: {} };
  if (
    ![1, 2].includes(groups.schema) ||
    !groups.scopes ||
    typeof groups.scopes !== "object" ||
    Array.isArray(groups.scopes)
  )
    throw Error("Unsupported group store");
  if (groups.legacyConnectionId && groups.legacyConnectionId !== connectionId)
    throw Error("Group history is already bound to a different connection");
  const staging = target + ".binding-" + randomUUID();
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  await fs.mkdir(staging, { mode: 0o700 });
  const report = {
    rooms: 0,
    entries: 0,
    scopes: 0,
    quarantinedScopes: [],
    backup: source,
  };
  try {
    const candidates = new Map();
    if (await exists(path.join(source, archive))) {
      const key = await optional(path.join(source, archive + ".key"));
      if (key?.length !== 32)
        throw Error(
          "Archive signing key missing or invalid; source remains untouched",
        );
      const input = new DatabaseSync(path.join(source, archive), {
        readOnly: true,
      });
      try {
        await backup(input, path.join(staging, archive));
      } finally {
        input.close();
      }
      await fs.writeFile(path.join(staging, archive + ".key"), key, {
        mode: 0o600,
      });
      await fs.chmod(path.join(staging, archive), 0o600);
      const db = new DatabaseSync(path.join(staging, archive));
      try {
        const rooms = db.prepare("SELECT * FROM rooms").all();
        for (const row of rooms) {
          const key = `${row.actor}:${row.workspace}`;
          const value = JSON.stringify([row.actor, row.workspace]);
          const old = candidates.get(key);
          candidates.set(key, old && old !== value ? false : value);
        }
        const tables = db
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all()
          .map((r) => r.name);
        const children = tables.filter((name) =>
          db
            .prepare(`PRAGMA table_info("${name.replaceAll('"', '""')}")`)
            .all()
            .some((c) => c.name === "room"),
        );
        db.exec("BEGIN IMMEDIATE");
        try {
          db.exec(
            "CREATE TABLE IF NOT EXISTS management_metadata(k TEXT PRIMARY KEY,value TEXT NOT NULL)",
          );
          const binding = db
            .prepare(
              "SELECT value FROM management_metadata WHERE k='legacy_connection'",
            )
            .get();
          if (binding && binding.value !== connectionId)
            throw Error(
              "Legacy history is already bound to a different connection",
            );
          db.prepare(
            "INSERT OR IGNORE INTO management_metadata(k,value) VALUES('legacy_connection',?)",
          ).run(connectionId);
          for (const row of rooms) {
            // Existing namespaced rooms keep their original connection; a later
            // invocation must never adopt another connection's history.
            try {
              if (Array.isArray(JSON.parse(row.k))) continue;
            } catch {}
            if (row.k !== `${row.actor}:${row.workspace}:${row.group_id}`)
              continue;
            const next = roomIdentity(
              connectionId,
              row.actor,
              row.workspace,
              row.group_id,
            );
            if (db.prepare("SELECT k FROM rooms WHERE k=?").get(next))
              throw Error("Room binding collision; source remains untouched");
            db.prepare("UPDATE rooms SET k=? WHERE k=?").run(next, row.k);
            for (const table of children)
              db.prepare(
                `UPDATE "${table.replaceAll('"', '""')}" SET room=? WHERE room=?`,
              ).run(next, row.k);
            report.rooms++;
          }
          const replacements = new Map();
          const entries = db
            .prepare(
              "SELECT e.*,r.workspace FROM entries e JOIN rooms r ON r.k=e.room",
            )
            .all();
          for (const row of entries) {
            if (!ownsRoom(connectionId, row.room)) continue;
            const data = JSON.parse(row.data);
            if (
              data.external &&
              data.comment_id &&
              row.id === data.comment_id
            ) {
              const next = nativeEntryIdentity(
                row.room,
                "comment",
                data.comment_id,
              );
              replacements.set(row.id, next);
              db.prepare("UPDATE entries SET id=? WHERE seq=?").run(
                next,
                row.seq,
              );
            }
            if (data.comment_id)
              data.sourceRef = {
                connectionId,
                scopeId: row.workspace,
                kind: "comment",
                id: data.comment_id,
              };
            db.prepare("UPDATE entries SET data=? WHERE seq=?").run(
              JSON.stringify(data),
              row.seq,
            );
            report.entries++;
          }
          // Only internal references are remapped. Native comment/task/session
          // IDs and signed archive metadata remain exactly as originally stored.
          for (const table of ["entries", "turns"]) {
            const refKeys =
              table === "entries"
                ? ["id", "reply_to", "parent_entry", "topic_id"]
                : ["user_entry", "handoff_entry"];
            for (const row of db
              .prepare(`SELECT rowid AS rid,room,data FROM "${table}"`)
              .all()) {
              if (!ownsRoom(connectionId, row.room)) continue;
              const value = JSON.parse(row.data);
              for (const key of refKeys)
                if (typeof value[key] === "string")
                  value[key] = replacements.get(value[key]) || value[key];
              if (table === "entries" && value.quoted_message?.id)
                value.quoted_message.id =
                  replacements.get(value.quoted_message.id) ||
                  value.quoted_message.id;
              db.prepare(`UPDATE "${table}" SET data=? WHERE rowid=?`).run(
                JSON.stringify(value),
                row.rid,
              );
            }
          }
          // Read marks are local metadata too. Namespace their user key without
          // pretending the native principal itself changed.
          if (tables.includes("autopilot_account_reads")) {
            for (const row of db
              .prepare("SELECT rowid AS rid,user FROM autopilot_account_reads")
              .all()) {
              try {
                if (Array.isArray(JSON.parse(row.user))) continue;
              } catch {}
              db.prepare(
                "UPDATE autopilot_account_reads SET user=? WHERE rowid=?",
              ).run(JSON.stringify([connectionId, row.user]), row.rid);
            }
          }
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      } finally {
        db.close();
      }
    }
    const scopeFor = (key) => {
      try {
        const parts = JSON.parse(key);
        if (Array.isArray(parts) && parts.length === 3) return key;
      } catch {}
      const known = candidates.get(key);
      let parts = known ? JSON.parse(known) : null;
      // Multica's legacy workspace IDs are UUIDs; ambiguous opaque legacy keys
      // need room columns or stay quarantined instead of being split on ':'.
      const match = key.match(/^(.+):([a-f\d]{8}-[a-f\d-]{27})$/i);
      if (known !== false && !parts && match) parts = [match[1], match[2]];
      if (!parts) {
        if (!report.quarantinedScopes.includes(key))
          report.quarantinedScopes.push(key);
        return key;
      }
      report.scopes++;
      return scopeIdentity(connectionId, ...parts);
    };
    const convert = (collection) => {
      const next = Object.create(null);
      for (const [key, data] of Object.entries(collection || {})) {
        const bound = scopeFor(key);
        if (Object.hasOwn(next, bound))
          throw Error("Scope binding collision; source remains untouched");
        next[bound] = data;
      }
      return next;
    };
    const output = {
      ...groups,
      schema: 2,
      legacyConnectionId: connectionId,
      scopes: convert(groups.scopes),
      views: convert(groups.views),
    };
    await fs.writeFile(
      path.join(staging, "groups.json"),
      JSON.stringify(output),
      { mode: 0o600 },
    );
    if (sourceHash !== (await fingerprint(source)))
      throw Error(
        "Source changed during offline migration; stop all services first",
      );
    const outputHash = await fingerprint(staging);
    await fs.writeFile(
      path.join(staging, manifest),
      JSON.stringify({
        version: 1,
        connectionId,
        sourceHash,
        outputHash,
        report,
      }),
      { mode: 0o600 },
    );
    await fs.rename(staging, target);
    return { ...report, alreadyBound: false };
  } catch (error) {
    // Staging contains only this invocation's disposable copy, never the source.
    await fs.rm(staging, { recursive: true, force: true });
    throw error;
  }
}
