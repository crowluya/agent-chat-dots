import type { Identity } from "../contracts/management/index.ts";

let epoch = 0;
let identity: Identity | null = null;
let legacyStorageConnection: string | null = null;
export const legacyStorageOwner = () => legacyStorageConnection;
export function installLegacyStorageBinding(connection: string | null) {
  legacyStorageConnection = connection;
}
export const sessionEpoch = () => epoch;
export const sessionIdentity = () => identity;
export function beginSessionChange() {
  legacyStorageConnection = null;
  identity = null;
  epoch++;
}
export function installSession(next: Identity) {
  if (JSON.stringify(identity) !== JSON.stringify(next)) {
    legacyStorageConnection = null;
    identity = next;
    epoch++;
  }
}
export function sameSession(expected: Identity) {
  return (
    identity?.generation === expected.generation &&
    identity?.connectionId === expected.connectionId &&
    identity?.principalId === expected.principalId
  );
}
