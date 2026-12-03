import { migrateGroupData } from "../server/group-data-migration.mjs";
const [offline, target, ...sources] = process.argv.slice(2);
if (offline !== "--offline" || !target || !sources.length) {
  console.error(
    "Stop all group services first. Usage: node scripts/migrate-group-data.mjs --offline NEW_TARGET SOURCE [SOURCE...]",
  );
  process.exitCode = 1;
} else {
  const result = await migrateGroupData({ sources, target });
  console.log(
    JSON.stringify({
      migrated: true,
      groups: result.groups,
      scopes: result.scopes,
      tables: result.conversation?.counts,
    }),
  );
}
