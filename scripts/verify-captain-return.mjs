// Read-only inspection of one operator-selected, owner-scoped stored reply.
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
const option = (name) => {
  const i = process.argv.indexOf(name);
  if (i < 0 || !process.argv[i + 1]) throw Error("Missing " + name);
  return process.argv[i + 1];
};
const service = JSON.parse(await fs.readFile(option("--service"), "utf8"));
const release = process.argv.includes("--source")
  ? option("--source")
  : service.release;
const { IssueGroups } = await import(
  pathToFileURL(path.join(release, "server/issue-groups.mjs"))
);
const db = new DatabaseSync(
  path.join(service.data, "group-conversations.sqlite"),
  { readOnly: true },
);
try {
  const user = option("--user"),
    workspace = option("--workspace"),
    groupID = option("--group"),
    entryID = option("--entry");
  const row = db
    .prepare("SELECT k FROM rooms WHERE actor=? AND workspace=? AND group_id=?")
    .get(user, workspace, groupID);
  if (!row) throw Error("Requested scoped group not found");
  const store = JSON.parse(
    await fs.readFile(path.join(service.data, "groups.json"), "utf8"),
  );
  const connection = JSON.parse(row.k)[0],
    scoped = JSON.stringify([connection, user, workspace]);
  const group = store.scopes?.[scoped]?.find((g) => g.id === groupID);
  if (!group) throw Error("Requested group configuration not found");
  const engine = Object.create(IssueGroups.prototype);
  engine.db = db;
  engine.connectionId = connection;
  const entry = engine.entry(entryID);
  if (!entry || entry.room !== row.k)
    throw Error("Reply does not belong to requested group");
  const view = engine.handoffView(row.k, entry, group);
  if (!view) throw Error("Reply source is not verified");
  console.log(
    JSON.stringify({
      readOnly: true,
      verifiedSource: true,
      canResume: view.can_resume,
      existingDeliveries: view.deliveries.length,
      previouslyBlockedCaptain: view.blocked.some(
        (b) =>
          b.agent_id === group.captain_id &&
          b.reason === "已参与此转交链，未重复唤醒",
      ),
      modelCalls: 0,
      chatWrites: 0,
    }),
  );
} finally {
  db.close();
}
