import { newRequestID } from "./request-id.ts";
export type SendAttempt<T = any> = {
  id: string;
  revision: number;
  snapshot: T;
  payload: any;
  phase: "pending" | "uncertain";
};
export type ComposerState<T = any> = {
  draft: T;
  revision: number;
  attempt: SendAttempt<T> | null;
  error: string;
  composing: boolean;
};
type Entry = {
  state: ComposerState;
  persist: (draft: any) => void;
  allowed: boolean;
  deferred?: () => void;
};
// Owned by one confirmed connection/principal/workspace/login generation.
// This records explicit submissions; it never dispatches or retries a request.
export function createChatComposerStore(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
) {
  const entries = new Map<string, Entry>(),
    listeners = new Map<string, Set<() => void>>();
  let closed = false;
  const diskKey = (key: string) => `acs-chat-submission:v1:${key}`;
  const persist = (key: string, entry: Entry) => {
    if (closed) return;
    try {
      entry.persist(entry.state.draft);
    } catch {}
    try {
      if (entry.state.attempt)
        storage?.setItem(
          diskKey(key),
          JSON.stringify({
            draft: entry.state.draft,
            revision: entry.state.revision,
            attempt: entry.state.attempt,
          }),
        );
      else storage?.removeItem(diskKey(key));
    } catch {
      /* Unavailable storage must not block local editing. */
    }
  };
  const notify = (key: string) => {
    for (const fn of listeners.get(key) || []) fn();
  };
  const change = (
    key: string,
    update: (state: ComposerState) => ComposerState,
  ) => {
    const entry = entries.get(key);
    if (!entry || closed) return;
    const state = update(entry.state);
    if (state === entry.state) return;
    entry.state = state;
    persist(key, entry);
    notify(key);
  };
  const retire = (state: ComposerState): ComposerState => {
    const sent = new Set<string>(
      state.attempt?.snapshot.files?.map((f: any) => f.id) || [],
    );
    return {
      ...state,
      draft: sent.size
        ? {
            ...state.draft,
            files: state.draft.files.map((f: any) =>
              sent.has(f.id) ? { ...f, owned: false } : f,
            ),
          }
        : state.draft,
      attempt: null,
      error: "",
      composing: false,
    };
  };
  const current = (key: string, attempt: SendAttempt) => {
    const entry = entries.get(key);
    return !closed && entry?.allowed && entry.state.attempt?.id === attempt.id;
  };
  return {
    open<T>(key: string, initial: () => T, save: (draft: T) => void) {
      if (!entries.has(key)) {
        let state: ComposerState<T> = {
          draft: initial(),
          revision: 0,
          attempt: null,
          error: "",
          composing: false,
        };
        try {
          const saved = JSON.parse(storage?.getItem(diskKey(key)) || "null");
          if (
            saved?.attempt &&
            typeof saved.attempt.id === "string" &&
            Number.isSafeInteger(saved.revision) &&
            saved.draft &&
            typeof saved.draft.text === "string" &&
            Array.isArray(saved.draft.files) &&
            Object.entries(state.draft as object).every(([key, value]) =>
              value === null
                ? typeof saved.draft[key] === "object"
                : Array.isArray(value)
                  ? Array.isArray(saved.draft[key])
                  : typeof saved.draft[key] === typeof value,
            ) &&
            saved.attempt.snapshot &&
            typeof saved.attempt.snapshot.text === "string" &&
            Array.isArray(saved.attempt.snapshot.files) &&
            saved.attempt.payload &&
            typeof saved.attempt.payload === "object"
          ) {
            state = {
              ...state,
              draft: saved.draft,
              revision: saved.revision,
              attempt: { ...saved.attempt, phase: "uncertain" },
            };
          }
        } catch {}
        entries.set(key, { state, persist: save, allowed: true });
      } else entries.get(key)!.persist = save;
      return entries.get(key)!.state as ComposerState<T>;
    },
    get<T>(key: string) {
      return entries.get(key)!.state as ComposerState<T>;
    },
    subscribe(key: string, fn: () => void) {
      const set = listeners.get(key) || new Set();
      listeners.set(key, set);
      set.add(fn);
      return () => {
        set.delete(fn);
        if (!set.size) listeners.delete(key);
      };
    },
    edit<T>(key: string, update: (draft: T) => T) {
      change(key, (state) => {
        const draft = update(state.draft);
        return JSON.stringify(draft) === JSON.stringify(state.draft)
          ? state
          : { ...state, draft, revision: state.revision + 1 };
      });
    },
    composition(key: string, composing: boolean) {
      const entry = entries.get(key);
      if (!entry || closed || entry.state.composing === composing) return;
      change(key, (state) => ({
        ...state,
        composing,
        revision: state.revision + (composing ? 1 : 0),
      }));
      if (!composing) {
        const finish = entry.deferred;
        entry.deferred = undefined;
        finish?.();
      }
    },
    begin<T>(key: string, payload: any): SendAttempt<T> | undefined {
      const entry = entries.get(key);
      if (
        closed ||
        !entry?.allowed ||
        entry.state.attempt ||
        entry.state.composing
      )
        return;
      const attempt: SendAttempt<T> = {
        id: newRequestID(),
        revision: entry.state.revision,
        snapshot: structuredClone(entry.state.draft),
        payload: structuredClone(payload),
        phase: "pending",
      };
      change(key, (state) => ({ ...state, attempt, error: "" }));
      return attempt;
    },
    prepare(key: string, attempt: SendAttempt, payload: any) {
      if (!current(key, attempt) || attempt.phase !== "pending") return false;
      attempt.payload = structuredClone(payload);
      change(key, (state) => ({ ...state, attempt: { ...attempt } }));
      return true;
    },
    retry<T>(key: string): SendAttempt<T> | undefined {
      const entry = entries.get(key);
      if (
        closed ||
        !entry?.allowed ||
        entry.state.attempt?.phase !== "uncertain" ||
        entry.state.composing
      )
        return;
      const attempt = { ...entry.state.attempt, phase: "pending" as const };
      change(key, (state) => ({ ...state, attempt, error: "" }));
      return attempt;
    },
    current,
    acknowledge<T>(
      key: string,
      attempt: SendAttempt<T>,
      cleanup: (draft: T, snapshot: T, unchanged: boolean) => T,
    ) {
      if (!current(key, attempt)) return false;
      const finish = () => {
        if (!current(key, attempt)) return;
        change(key, (state) => ({
          ...state,
          draft: cleanup(
            state.draft,
            attempt.snapshot,
            state.revision === attempt.revision,
          ),
          revision: state.revision + 1,
          attempt: null,
          error: "",
        }));
      };
      const entry = entries.get(key)!;
      if (entry.state.composing) entry.deferred = finish;
      else finish();
      return true;
    },
    fail(key: string, attempt: SendAttempt, error: string, uncertain: boolean) {
      if (!current(key, attempt)) return false;
      change(key, (state) => ({
        ...state,
        attempt: uncertain ? { ...attempt, phase: "uncertain" } : null,
        error,
      }));
      return true;
    },
    clearAttempt(key: string) {
      const entry = entries.get(key);
      if (entry) entry.deferred = undefined;
      change(key, retire);
    },
    allow(key: string) {
      const entry = entries.get(key);
      if (entry) entry.allowed = true;
    },
    invalidate(key: string) {
      const entry = entries.get(key);
      if (!entry) return;
      entry.allowed = false;
      entry.deferred = undefined;
      change(key, retire);
    },
    clear() {
      for (const [key, entry] of entries) {
        entry.deferred = undefined;
        entry.allowed = false;
        change(key, retire);
      }
    },
    invalidateRoom(kind: string, id: string) {
      for (const [key, entry] of entries) {
        let parts;
        try {
          parts = JSON.parse(key);
        } catch {
          continue;
        }
        if (parts[4] !== `composer-${kind}` || parts[5] !== id) continue;
        entry.allowed = false;
        entry.deferred = undefined;
        change(key, retire);
      }
    },
    dispose() {
      if (closed) return;
      for (const key of entries.keys())
        try {
          storage?.removeItem(diskKey(key));
        } catch {}
      closed = true;
      entries.clear();
      listeners.clear();
    },
  };
}
export type ChatComposerStore = ReturnType<typeof createChatComposerStore>;
