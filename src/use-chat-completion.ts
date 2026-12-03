import { useEffect, useRef, useState } from "react";
import { api, jsonBody } from "./api";
export type CompletionContext = {
  scope: string;
  kind:
    | "direct"
    | "group"
    | "orca-direct"
    | "orca-bot"
    | "orca-group"
    | "orca-bot-setup";
  id: string;
  history: { role: string; content: string }[];
};
export function useChatCompletion(
  context: CompletionContext | undefined,
  workspace: string,
  prefix: string,
  active: boolean,
) {
  const [result, setResult] = useState({ key: "", suffix: "", status: "" });
  const [dismissed, setDismissed] = useState("");
  const history = JSON.stringify(
    (context?.history || [])
      .filter((m) => ["user", "assistant"].includes(m.role))
      .slice(-12)
      .map((m) => ({ role: m.role, content: m.content.slice(-900) })),
  );
  const key = JSON.stringify([context?.scope, prefix, history]);
  const latest = useRef(key);
  latest.current = key;
  useEffect(() => {
    setDismissed("");
  }, [prefix, context?.scope]);
  useEffect(() => {
    if (
      !active ||
      !context ||
      key === dismissed ||
      prefix.length > 4000 ||
      (!prefix && history === "[]")
    )
      return;
    const controller = new AbortController();
    let live = true;
    const timer = setTimeout(() => {
      setResult({ key, suffix: "", status: "loading" });
      void api<{ suffix: string; available: boolean }>(
        "/app/chat/autocomplete",
        workspace,
        {
          ...jsonBody({
            kind: context.kind,
            id: context.id,
            prefix,
            history: JSON.parse(history),
          }),
          signal: controller.signal,
        },
      )
        .then((data) => {
          if (live && latest.current === key)
            setResult({
              key,
              suffix: typeof data.suffix === "string" ? data.suffix : "",
              status: !data.available
                ? "unavailable"
                : data.suffix
                  ? ""
                  : "empty",
            });
        })
        .catch(() => {
          if (live) setResult({ key, suffix: "", status: "unavailable" });
        });
    }, 750);
    return () => {
      live = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, active, dismissed, workspace]);
  return {
    suffix:
      active && key !== dismissed && result.key === key ? result.suffix : "",
    status: active && result.key === key ? result.status : "",
    dismiss: () => {
      setDismissed(key);
      setResult({ key, suffix: "", status: "" });
    },
  };
}
