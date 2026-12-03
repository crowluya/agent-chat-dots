import { reportUnauthorized } from "./auth-loss.ts";
import { sessionIdentity, sessionEpoch } from "./browser-session";
import { networkRequests } from "./request-scheduler";
import { fetchPreviewBlob } from "./attachment-preview-load";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api, ApiError } from "./api";
import {
  createAttachmentCache,
  type AttachmentCache,
} from "./attachment-cache";

const Cache = createContext<AttachmentCache | null>(null);
export const useAttachmentCache = () => useContext(Cache);

export function AttachmentCacheProvider({
  workspace,
  children,
}: {
  workspace: string;
  children: ReactNode;
}) {
  const [owner] = useState(() => ({
    identity: sessionIdentity(),
    epoch: sessionEpoch(),
  }));
  const assertOwner = () => {
    if (sessionEpoch() !== owner.epoch)
      throw new ApiError("会话已切换，请重新打开附件。", 409);
  };
  const [cache] = useState(() =>
    createAttachmentCache({
      authorize: (file, signal) =>
        api(`/api/attachments/${file.id}`, workspace, { signal }),
      download: (file, image, signal, thumbnail) =>
        networkRequests.run(
          () =>
            fetchPreviewBlob(file, workspace, {
              image,
              thumbnail,
              signal,
              generation: owner.identity?.generation,
              assertCurrent: assertOwner,
              onUnauthorized: () => void reportUnauthorized(),
            }),
          { signal, priority: thumbnail ? "background" : "foreground" },
        ),
    }),
  );
  const mounted = useRef<AttachmentCache | null>(null);
  useEffect(() => {
    mounted.current = cache;
    return () => {
      mounted.current = null;
      queueMicrotask(() => {
        if (mounted.current !== cache) cache.clear();
      });
    };
  }, [cache]);
  return <Cache.Provider value={cache}>{children}</Cache.Provider>;
}
