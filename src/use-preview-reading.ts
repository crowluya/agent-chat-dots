import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Context } from "../contracts/management/index.ts";
import { sameSession } from "./browser-session.ts";
import { storageKey } from "./bound-storage.ts";
import {
  createReadingStore,
  readingPosition,
  type ReadingPosition,
  type ReadingState,
} from "./preview-reading-state.ts";

// Components using this hook are keyed by identity/file/version. Delayed writes
// from an unmounted old login cannot overwrite a new user's reading state.
export function usePreviewReading(
  context: Context,
  id: string,
  version: string,
) {
  const store = useMemo(() => {
    let storage: Storage | undefined;
    try {
      storage = localStorage;
    } catch {}
    return createReadingStore(
      storage,
      storageKey(context, "preview-reading-v1"),
    );
  }, [context.connectionId, context.principalId, context.scopeId]);
  const [initial] = useState(() => store.read(id, version));
  const state = useRef<ReadingState>(initial);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dirty = useRef(false);
  const controller = useMemo(() => {
    const flush = () => {
      clearTimeout(timer.current);
      if (dirty.current && sameSession(context)) store.write(id, state.current);
      dirty.current = false;
    };
    const update = (patch: Partial<ReadingState>) => {
      if (!sameSession(context)) return;
      state.current = { ...state.current, ...patch };
      dirty.current = true;
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, 200);
    };
    return {
      initial: state.current,
      position: (mode: keyof ReadingState["positions"]) =>
        state.current.positions[mode] || { x: 0, y: 0 },
      save: (mode: keyof ReadingState["positions"], p: ReadingPosition) =>
        update({
          positions: { ...state.current.positions, [mode]: readingPosition(p) },
        }),
      update,
      flush,
    };
  }, [store, context.generation, id, version]);
  useLayoutEffect(() => {
    const hide = () => controller.flush();
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", hide);
      controller.flush();
    };
  }, [controller]);
  return controller;
}
export type PreviewReading = ReturnType<typeof usePreviewReading>;

export function useReadingScroll<E extends HTMLElement = HTMLDivElement>(
  reading: PreviewReading,
  mode: "preview" | "source" | "image",
  ready = true,
) {
  const ref = useRef<E | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !ready) return;
    const target = reading.position(mode);
    let restoring = true,
      frame = 0;
    const start = performance.now();
    const restore = () => {
      if (!restoring) return;
      element.scrollLeft = target.x;
      element.scrollTop = target.y;
      if (
        (element.scrollWidth - element.clientWidth >= target.x &&
          element.scrollHeight - element.clientHeight >= target.y) ||
        performance.now() - start > 3000
      ) {
        restoring = false;
      } else frame = requestAnimationFrame(restore);
    };
    restore();
    const save = () => {
      if (!restoring && element.isConnected && element.clientHeight > 0)
        reading.save(mode, { x: element.scrollLeft, y: element.scrollTop });
    };
    const interact = () => {
      restoring = false;
      cancelAnimationFrame(frame);
    };
    const events = ["wheel", "pointerdown", "touchstart", "keydown"] as const;
    element.addEventListener("scroll", save, { passive: true });
    for (const event of events)
      element.addEventListener(event, interact, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      element.removeEventListener("scroll", save);
      for (const event of events) element.removeEventListener(event, interact);
      save();
      reading.flush();
    };
  }, [reading, mode, ready]);
  return ref;
}
