import { useEffect, useRef, useState, useSyncExternalStore } from "react";

const visibilityListeners = new Set<() => void>();
const changed = () => {
  for (const listener of visibilityListeners) listener();
};
const subscribeVisibility = (listener: () => void) => {
  if (!visibilityListeners.size)
    document.addEventListener("visibilitychange", changed);
  visibilityListeners.add(listener);
  return () => {
    visibilityListeners.delete(listener);
    if (!visibilityListeners.size)
      document.removeEventListener("visibilitychange", changed);
  };
};
const pageSnapshot = () => document.visibilityState !== "hidden";
export function usePageVisible() {
  return useSyncExternalStore(subscribeVisibility, pageSnapshot, () => true);
}

export function useViewport() {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries.some((entry) => entry.isIntersecting)),
      { rootMargin: "300px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return { ref, visible };
}
