import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { ChatComposerStore } from "./chat-composer-store.ts";
export function useChatComposer<T>(
  store: ChatComposerStore,
  key: string,
  initial: () => T,
  persist: (draft: T) => void,
) {
  store.open(key, initial, persist);
  useEffect(() => () => store.composition(key, false), [store, key]);
  const subscribe = useCallback(
    (fn: () => void) => store.subscribe(key, fn),
    [store, key],
  );
  const snapshot = useCallback(() => store.get<T>(key), [store, key]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
