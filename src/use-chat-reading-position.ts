import { useLayoutEffect, type RefObject } from "react";
import { useChatSessionCache } from "./chat-cache-provider.tsx";
import {
  captureReadingPosition,
  restoreReadingPosition,
} from "./chat-reading-position.ts";

export function useChatReadingPosition(
  key: string,
  scroll: RefObject<HTMLDivElement | null>,
  following: RefObject<boolean>,
  ready: boolean,
) {
  const cache = useChatSessionCache();
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!ready || !el) return;
    const saved = cache.positions.get(key);
    if (saved) {
      following.current = saved.following;
      if (!restoreReadingPosition(el, saved)) following.current = true;
    }
    let frame = 0;
    const save = () => {
      frame = 0;
      cache.positions.set(key, captureReadingPosition(el, following.current));
    };
    const changed = () => {
      if (!frame) frame = requestAnimationFrame(save);
    };
    el.addEventListener("scroll", changed, { passive: true });
    return () => {
      const pending = frame;
      cancelAnimationFrame(frame);
      // Scroll events already saved the stable geometry. Unmounting descendants
      // can change layout before cleanup; don't overwrite it with teardown geometry.
      if (pending && el.isConnected) save();
      el.removeEventListener("scroll", changed);
    };
  }, [key, ready, cache, scroll, following]);
}
