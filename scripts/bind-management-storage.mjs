import { bindManagementStorage } from "../server/management-storage-migration.mjs";
const [offline, source, target, connectionId, ...extra] = process.argv.slice(2);
if (offline !== "--offline" || !connectionId || extra.length) {
  console.error(
    "Stop all group services first. Usage: node scripts/bind-management-storage.mjs --offline SOURCE NEW_TARGET ORIGINAL_CONNECTION_ID",
  );
  process.exitCode = 1;
} else {
  console.log(
    JSON.stringify(
      await bindManagementStorage({ source, target, connectionId }),
    ),
  );
}
