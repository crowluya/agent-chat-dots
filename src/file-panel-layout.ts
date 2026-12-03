import { useEffect, useRef, useState } from "react";
import { clampSize } from "./chat-layout";

const defaults = { panel: 640, tree: 220 };
export function useFilePanelLayout(key: string) {
  const panel = useRef<HTMLElement>(null);
  const [stored, setStored] = useState(() => {
    try {
      const value = JSON.parse(localStorage.getItem(key) || "{}");
      return {
        panel: Number.isFinite(value.panel) ? value.panel : defaults.panel,
        tree: Number.isFinite(value.tree) ? value.tree : defaults.tree,
      };
    } catch {
      return defaults;
    }
  });
  const [space, setSpace] = useState({
    available: innerWidth - 380,
    viewport: innerWidth,
  });
  useEffect(() => {
    const parent = panel.current?.parentElement;
    const measure = () =>
      setSpace({
        available: parent?.getBoundingClientRect().width || innerWidth,
        viewport: innerWidth,
      });
    const observer = new ResizeObserver(measure);
    if (parent) observer.observe(parent);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  const panelMax = Math.max(420, Math.min(1200, space.available - 326));
  const width = clampSize(stored.panel, 420, panelMax);
  const treeMax = Math.max(
    140,
    Math.min(520, (space.viewport <= 1100 ? space.viewport : width) - 230),
  );
  const tree = clampSize(stored.tree, 140, treeMax);
  const change = (part: keyof typeof defaults, value: number) => {
    setStored((old) => {
      const next = {
        ...old,
        [part]: clampSize(
          value,
          part === "panel" ? 420 : 140,
          part === "panel" ? panelMax : treeMax,
        ),
      };
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* Dragging works without persistence. */
      }
      return next;
    });
  };
  return { panel, width, panelMax, tree, treeMax, change, defaults };
}
