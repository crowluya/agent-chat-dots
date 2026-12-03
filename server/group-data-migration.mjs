import fs from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { DatabaseSync, backup } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";

const archive = "group-conversations.sqlite";
const optional = async (file) =>
  fs.readFile(file).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
const hash = (value) => createHash("sha256").update(value).digest("hex");
export function conversationFingerprint(file) {
  // Sources must be offline. Opening writable also recovers an existing WAL.
  const db = new DatabaseSync(file);
  try {
    const tables = db
      .prepare(
        "SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name",
      )
      .all();
    const digest = createHash("sha256"),
      counts = {};
    for (const { name, sql } of tables) {
      const rows = db
        .prepare(`SELECT * FROM "${name.replaceAll('"', '""')}" ORDER BY rowid`)
        .all();
      counts[name] = rows.length;
      digest.update(sql || "");
      digest.update(JSON.stringify(rows));
    }
    return {
      hash: digest.digest("hex"),
      counts,
      populated: Object.entries(counts).some(
        ([name, n]) => name !== "sqlite_sequence" && n > 0,
      ),
    };
  } finally {
    db.close();
  }
}

// This is an offline, fail-closed migration. It never rewrites source files or
// remaps sequence numbers: those numbers and the key authenticate archives.
export async function migrateGroupData({ sources, target }) {
  if (!sources?.length || !target)
    throw Error("Sources and a new target directory are required");
  target = path.resolve(target);
  try {
    await fs.stat(target);
    throw Error("Target already exists; use a new directory");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const merged = {
      schema: 1,
      scopes: Object.create(null),
      views: Object.create(null),
    },
    archives = [];
  for (const source of [...new Set(sources.map((s) => path.resolve(s)))]) {
    if (source === target) throw Error("Source and target must differ");
    if (!(await fs.stat(source)).isDirectory())
      throw Error("Source must be a directory");
    const raw = await optional(path.join(source, "groups.json"));
    if (raw) {
      const data = JSON.parse(raw);
      if (
        ![1, 2].includes(data.schema) ||
        !data.scopes ||
        typeof data.scopes !== "object" ||
        Array.isArray(data.scopes) ||
        Object.keys(data).some(
          (key) =>
            !["schema", "scopes", "views", "legacyConnectionId"].includes(key),
        )
      )
        throw Error("Unsupported group store schema");
      if (data.schema === 2) merged.schema = 2;
      if (data.legacyConnectionId) {
        if (
          merged.legacyConnectionId &&
          merged.legacyConnectionId !== data.legacyConnectionId
        )
          throw Error(
            "Different legacy connection bindings require separate stores",
          );
        merged.legacyConnectionId = data.legacyConnectionId;
      }
      for (const [scope, groups] of Object.entries(data.scopes)) {
        if (!Array.isArray(groups)) throw Error("Invalid group scope");
        const destination = (merged.scopes[scope] ||= []);
        for (const group of groups) {
          if (!group?.id) throw Error("Invalid group id");
          const existing = destination.find((g) => g.id === group.id);
          if (existing && !isDeepStrictEqual(existing, group))
            throw Error("Conflicting group configuration; migration stopped");
          if (!existing) destination.push(group);
        }
      }
      for (const [scope, views] of Object.entries(data.views || {})) {
        const destination = (merged.views[scope] ||= {});
        for (const [id, date] of Object.entries(views)) {
          if (
            typeof date !== "string" ||
            !date.endsWith("Z") ||
            !Number.isFinite(Date.parse(date))
          )
            throw Error("Invalid project view timestamp");
          // Date.parse truncates nanoseconds; use the same ordering as GroupStore.
          const order = (value) =>
            value.replace(
              /(\.\d+)?Z$/,
              (_, fraction) =>
                "." + (fraction ? fraction.slice(1) : "").padEnd(9, "0") + "Z",
            );
          if (!destination[id] || order(date) > order(destination[id]))
            destination[id] = date;
        }
      }
    }
    if (await optional(path.join(source, archive))) {
      const key = await optional(path.join(source, archive + ".key"));
      if (key?.length !== 32)
        throw Error(
          "Archive key missing or invalid; refusing unsigned history",
        );
      archives.push({
        source,
        key,
        fingerprint: conversationFingerprint(path.join(source, archive)),
      });
    }
  }
  const populated = archives.filter((a) => a.fingerprint.populated);
  const selected = populated[0] || archives[0];
  if (
    populated.some(
      (a) =>
        a.fingerprint.hash !== selected.fingerprint.hash ||
        !a.key.equals(selected.key),
    )
  )
    throw Error(
      "Multiple different nonempty conversation archives require manual reconciliation; sources untouched",
    );
  const staging = target + ".preparing-" + randomUUID();
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  await fs.mkdir(staging, { mode: 0o700 });
  try {
    await fs.writeFile(
      path.join(staging, "groups.json"),
      JSON.stringify(merged),
      { mode: 0o600 },
    );
    if (selected) {
      const db = new DatabaseSync(path.join(selected.source, archive));
      try {
        await backup(db, path.join(staging, archive));
      } finally {
        db.close();
      }
      await fs.chmod(path.join(staging, archive), 0o600);
      await fs.writeFile(path.join(staging, archive + ".key"), selected.key, {
        mode: 0o600,
      });
      if (
        conversationFingerprint(path.join(staging, archive)).hash !==
        selected.fingerprint.hash
      )
        throw Error("Archive backup verification failed");
    }
    const manifest = {
      migratedAt: new Date().toISOString(),
      sources: sources.map((s) => path.resolve(s)),
      groups: Object.values(merged.scopes).reduce(
        (n, rows) => n + rows.length,
        0,
      ),
      scopes: Object.keys(merged.scopes).length,
      conversation: selected?.fingerprint || null,
      archiveKeyHash: selected ? hash(selected.key) : null,
    };
    await fs.writeFile(
      path.join(staging, "migration.json"),
      JSON.stringify(manifest, null, 2),
      { mode: 0o600 },
    );
    await fs.rename(staging, target);
    return manifest;
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true });
    throw error;
  }
}
