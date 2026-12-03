import { useEffect, useRef } from "react";
import { api, type TaskLog } from "./api";
import { readTaskMessages } from "./task-messages";
import { sameSession } from "./browser-session";
import { cachePrincipal, chatCachePrincipal } from "./management-client";
import { nativeEvents } from "./native-events";
import { useChatSessionCache } from "./chat-cache-provider";
import { createChatHistorySync } from "./chat-history-sync";
import type { Context } from "../contracts/management/index";

export function ChatHistorySync({
  context,
  path,
}: {
  context: Context;
  path: string;
}) {
  const cache = useChatSessionCache();
  const identity = JSON.stringify(context);
  const worker = useRef<ReturnType<typeof createChatHistorySync> | null>(null);
  const foreground = /^\/chat\/(direct|groups)\/([^/?]+)/.exec(path);
  const active = foreground
    ? `${foreground[1] === "direct" ? "direct" : "group"}:${foreground[2]}`
    : "";
  const latestActive = useRef(active);
  latestActive.current = active;
  useEffect(() => {
    const sync = createChatHistorySync({
      cache,
      principal: chatCachePrincipal(context),
      workspace: context.scopeId,
      read: api,
      pages: cache.pages,
      current: () => sameSession(context),
    });
    worker.current = sync;
    sync.foreground(latestActive.current);
    sync.visible(!document.hidden);
    const unsubscribe = nativeEvents.subscribe(context, (event) => {
      if (!sameSession(context)) return;
      const data = event.payload || {};
      if (event.type === "task:message") {
        readTaskMessages.ingest(
          cachePrincipal(context),
          context.scopeId,
          data as unknown as TaskLog,
        );
        return;
      }
      cache.ingest(chatCachePrincipal(context), context.scopeId, event);
      if (data.group_id) sync.invalidate("group", String(data.group_id));
      if (data.chat_session_id)
        sync.invalidate("direct", String(data.chat_session_id));
    });
    const visibility = () => sync.visible(!document.hidden);
    const focus = () => {
      if (!document.hidden) void sync.refresh();
    };
    const tick = setInterval(() => {
      if (!document.hidden) sync.tick();
    }, 1000);
    const lists = setInterval(focus, 15000);
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      sync.stop();
      unsubscribe();
      worker.current = null;
      clearInterval(tick);
      clearInterval(lists);
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [cache, identity]);
  useEffect(() => {
    worker.current?.foreground(active);
  }, [active]);
  return null;
}
