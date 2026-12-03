import {
  createContext,
  useContext,
  useEffect,
  useState,
  useRef,
  type ReactNode,
} from "react";
import {
  createChatSessionCache,
  type ChatSessionCache,
} from "./chat-session-cache.ts";

const Context = createContext<ChatSessionCache | null>(null);

export function ChatCacheProvider({
  children,
  cache,
}: {
  children: ReactNode;
  cache: ChatSessionCache;
}) {
  const mounted = useRef<ChatSessionCache | null>(null);
  const [ready, setReady] = useState<ChatSessionCache | null>(null);
  useEffect(() => {
    let active = true;
    void cache.ready.then(() => {
      if (active) setReady(cache);
    });
    return () => {
      active = false;
    };
  }, [cache]);
  useEffect(() => {
    mounted.current = cache;
    window.addEventListener("pagehide", cache.flush);
    return () => {
      mounted.current = null;
      window.removeEventListener("pagehide", cache.flush);
      // StrictMode replays effects on mount. Do not erase a restored preview
      // when this same authenticated owner immediately mounts again.
      queueMicrotask(() => {
        if (mounted.current !== cache) cache.release();
      });
    };
  }, [cache]);
  return (
    <Context.Provider value={cache}>
      {ready === cache ? (
        children
      ) : (
        <main className="app-loading" role="status">
          正在打开本地会话…
        </main>
      )}
    </Context.Provider>
  );
}

export function useChatSessionCache() {
  const shared = useContext(Context);
  const [local] = useState(createChatSessionCache);
  return shared || local;
}
