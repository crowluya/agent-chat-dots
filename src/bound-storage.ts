import type { Context } from "../contracts/management/index.ts";
import { legacyStorageOwner, sameSession } from "./browser-session.ts";

export const storageKey = (context: Context, kind: string, id: unknown = "") =>
  JSON.stringify([
    context.connectionId,
    context.principalId,
    context.scopeId,
    kind,
    id,
  ]);

// A server-side offline binding is the only authority for adopting an old
// browser key. Copy to the new namespace, retaining the old value as backup.
export function boundStorageKey(
  storage: Pick<Storage, "getItem" | "setItem">,
  context: Context,
  kind: string,
  legacyKey: string,
  id: unknown = "",
  suffixes: string[] = [],
) {
  const key = storageKey(context, kind, id);
  if (
    legacyStorageOwner() !== context.connectionId ||
    !sameSession(context) ||
    context.principalId.includes(":") ||
    context.scopeId.includes(":")
  )
    return key;
  try {
    for (const suffix of ["", ...suffixes]) {
      if (storage.getItem(key + suffix) !== null) continue;
      const original = storage.getItem(legacyKey + suffix);
      if (original !== null) storage.setItem(key + suffix, original);
    }
  } catch {
    /* A full or disabled store never removes the original draft. */
  }
  return key;
}
