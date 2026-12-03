import { useState } from "react";
import type { Context } from "../contracts/management/index";
import { boundStorageKey } from "./bound-storage";
export function usePreference<T>(
  ctx: {
    management: { client: { context: Context } };
    user: { id: string };
    workspace: { id: string };
  },
  name: string,
  initial: T,
): [T, (next: T) => void] {
  const key = boundStorageKey(
    localStorage,
    ctx.management.client.context,
    "mobile",
    `acs-mobile:${ctx.user.id}:${ctx.workspace.id}:${name}`,
    name,
  );
  const read = () => {
    try {
      return JSON.parse(localStorage.getItem(key) || "null") ?? initial;
    } catch {
      return initial;
    }
  };
  const [state, setState] = useState<{ key: string; value: T }>(() => ({
    key,
    value: read(),
  }));
  const value = state.key === key ? state.value : read();
  return [
    value,
    (next) => {
      localStorage.setItem(key, JSON.stringify(next));
      setState({ key, value: next });
    },
  ];
}
