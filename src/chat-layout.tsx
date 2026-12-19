import { t as translate } from "./i18n.ts";
import { useEffect, useRef, useState, type CSSProperties } from "react";

export const PANEL_DEFAULTS = { sidebar: 280, drawer: 300, composer: 190 };
const compactDefaults = { ...PANEL_DEFAULTS, composer: 120 };
export type Panel = keyof typeof PANEL_DEFAULTS;
export const clampSize = (value: number, min: number, max: number) =>
  Math.round(
    Math.max(min, Math.min(max, Number.isFinite(value) ? value : min)),
  );

export function ResizeHandle({
  label,
  orientation = "vertical",
  value,
  min,
  max,
  reset,
  onChange,
  reverse = false,
  className = "",
}: {
  label: string;
  orientation?: "vertical" | "horizontal";
  value: number;
  min: number;
  max: number;
  reset: number;
  reverse?: boolean;
  className?: string;
  onChange: (value: number) => void;
}) {
  const drag = useRef<{
    pointer: number;
    origin: number;
    value: number;
  } | null>(null);
  const coordinate = (e: { clientX: number; clientY: number }) =>
    orientation === "vertical" ? e.clientX : e.clientY;
  const finish = () => {
    drag.current = null;
  };
  return (
    <div
      role="separator"
      tabIndex={0}
      className={`chat-resizer ${orientation} ${className}`}
      aria-label={label}
      aria-orientation={orientation}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={translate("{0} 像素", [value])}
      title={translate("{0}：拖动或方向键调整，双击恢复默认", [label])}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { pointer: e.pointerId, origin: coordinate(e), value };
      }}
      onPointerMove={(e) => {
        const start = drag.current;
        if (start?.pointer === e.pointerId)
          onChange(
            clampSize(
              start.value + (coordinate(e) - start.origin) * (reverse ? -1 : 1),
              min,
              max,
            ),
          );
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onDoubleClick={() => onChange(clampSize(reset, min, max))}
      onKeyDown={(e) => {
        let next: number;
        if (e.key === "Home") next = min;
        else if (e.key === "End") next = max;
        else if (e.key === "Enter") next = reset;
        else if (
          (orientation === "vertical"
            ? ["ArrowLeft", "ArrowRight"]
            : ["ArrowUp", "ArrowDown"]
          ).includes(e.key)
        ) {
          const sign = ["ArrowLeft", "ArrowUp"].includes(e.key) ? -1 : 1;
          next = value + sign * (reverse ? -1 : 1) * (e.shiftKey ? 32 : 12);
        } else return;
        e.preventDefault();
        onChange(clampSize(next, min, max));
      }}
    >
      <span />
    </div>
  );
}

export function useChatLayout(
  storageKey: string,
  drawerOpen: boolean,
  compact = false,
) {
  const defaults = compact ? compactDefaults : PANEL_DEFAULTS;
  const [stored, setStored] = useState(defaults);
  const [viewport, setViewport] = useState({
    width: innerWidth,
    height: innerHeight,
  });
  useEffect(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(storageKey) || "{}");
      setStored(
        Object.fromEntries(
          Object.entries(defaults).map(([k, v]) => [
            k,
            Number.isFinite(raw[k]) ? raw[k] : v,
          ]),
        ) as typeof PANEL_DEFAULTS,
      );
    } catch {
      setStored(defaults);
    }
  }, [storageKey, defaults]);
  useEffect(() => {
    const update = () =>
      setViewport({ width: innerWidth, height: innerHeight });
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  const desktop = viewport.width >= 1024;
  // Reserve navigation and at least 420px for the conversation. Both sidebars
  // share the remaining budget so shrinking the window never pushes it away.
  const budget = Math.max(480, viewport.width - 104 - 420);
  const sidebarMax = Math.min(440, drawerOpen ? budget - 240 : budget);
  const sidebar = clampSize(stored.sidebar, 240, sidebarMax);
  const limits = {
    sidebar: [240, sidebarMax],
    drawer: [240, Math.min(420, budget - sidebar)],
    composer: [120, Math.max(120, Math.min(420, viewport.height - 340))],
  };
  const sizes = Object.fromEntries(
    Object.keys(PANEL_DEFAULTS).map((key) => {
      const panel = key as Panel;
      return [
        panel,
        clampSize(stored[panel], limits[panel][0], limits[panel][1]),
      ];
    }),
  ) as typeof PANEL_DEFAULTS;
  const change = (panel: Panel, value: number) =>
    setStored((old) => {
      const next = {
        ...old,
        [panel]: clampSize(value, limits[panel][0], limits[panel][1]),
      };
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        /* Private modes can disable persistence; dragging still works. */
      }
      return next;
    });
  const handle = (panel: Panel, label: string) => (
    <ResizeHandle
      label={label}
      orientation={panel === "composer" ? "horizontal" : "vertical"}
      reverse={panel !== "sidebar"}
      value={sizes[panel]}
      min={limits[panel][0]}
      max={limits[panel][1]}
      reset={defaults[panel]}
      onChange={(value) => change(panel, value)}
    />
  );
  return {
    desktop,
    sizes,
    handle,
    style: {
      "--chat-drawer-width": `${sizes.drawer}px`,
      "--chat-composer-height": `${sizes.composer}px`,
    } as CSSProperties,
  };
}
