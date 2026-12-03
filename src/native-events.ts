import type { Context } from "../contracts/management/index.ts";
import type { NativeEvent } from "./api.ts";
const scopeKey = (context: Context) =>
  JSON.stringify([
    context.connectionId,
    context.principalId,
    context.scopeId,
    context.generation,
  ]);
// Deliver every wire frame before React batches painting. No last-event state,
// cross-login replay, or persisted payloads; REST remains the gap repair path.
export function createNativeEvents() {
  const listeners = new Map<string, Set<(event: NativeEvent) => void>>();
  return {
    subscribe(context: Context, listener: (event: NativeEvent) => void) {
      const key = scopeKey(context),
        set = listeners.get(key) || new Set();
      listeners.set(key, set);
      set.add(listener);
      return () => {
        set.delete(listener);
        if (!set.size) listeners.delete(key);
      };
    },
    publish(context: Context, event: NativeEvent) {
      for (const listener of [...(listeners.get(scopeKey(context)) || [])]) {
        try {
          listener(event);
        } catch {
          /* One unmounted consumer cannot block others. */
        }
      }
    },
  };
}
export const nativeEvents = createNativeEvents();
