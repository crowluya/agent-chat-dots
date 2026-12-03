import { createHash } from "node:crypto";

// Standalone stores in tests/tools must still name their connection. The gateway
// always supplies its trusted configured ID; this default never adopts old data.
export const DEFAULT_CONNECTION = "local-multica";
export const scopeIdentity = (connection, principal, scope) =>
  JSON.stringify([connection, principal, scope]);
export const roomIdentity = (connection, principal, scope, group) =>
  JSON.stringify([connection, principal, scope, "group", group]);
export function ownsRoom(connection, key) {
  try {
    const parts = JSON.parse(key);
    return (
      Array.isArray(parts) &&
      parts.length === 5 &&
      parts[0] === connection &&
      parts[3] === "group"
    );
  } catch {
    return false;
  }
}
export const nativeEntryIdentity = (room, kind, id) => {
  const digest = createHash("sha256")
    .update(JSON.stringify([room, kind, id]))
    .digest("hex");
  // Internal IDs keep the application's UUID shape, independent of native IDs.
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
};
