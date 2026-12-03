import { t as translate } from "./i18n.ts";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { ResizeHandle, clampSize } from "./chat-layout";
import { TOOL_CARD_DEFAULTS, toolCardLimits } from "./tool-card-size";

export function useToolCardSize(visible: boolean, expanded: boolean) {
  const ref = useRef<HTMLElement>(null);
  const [available, setAvailable] = useState({
    width: 0,
    height: 600,
    gutter: 54,
  });
  const [preferred, setPreferred] = useState<{
    width: number;
    height: number | null;
  }>({ width: TOOL_CARD_DEFAULTS.width, height: null });
  useLayoutEffect(() => {
    if (!visible || !ref.current) return;
    const row = ref.current.closest(".message") || ref.current.parentElement;
    if (!row) return;
    const view = row.ownerDocument.defaultView!;
    const update = () => {
      const width = row.getBoundingClientRect().width,
        height = view.innerHeight,
        gutter =
          parseFloat(
            view
              .getComputedStyle(row)
              .getPropertyValue("--chat-message-gutter"),
          ) || 54;
      setAvailable((old) =>
        old.width === width && old.height === height && old.gutter === gutter
          ? old
          : { width, height, gutter },
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(row);
    view.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      view.removeEventListener("resize", update);
    };
  }, [visible]);
  const limits = toolCardLimits(
    available.width,
    available.height,
    available.gutter,
  );
  const width = clampSize(preferred.width, limits.minWidth, limits.maxWidth);
  const defaultHeight = expanded
    ? TOOL_CARD_DEFAULTS.expandedHeight
    : TOOL_CARD_DEFAULTS.previewHeight;
  const height = clampSize(
    preferred.height ?? defaultHeight,
    limits.minHeight,
    limits.maxHeight,
  );
  return {
    ref,
    style: {
      "--tool-card-width": `${width}px`,
      "--tool-log-height": `${height}px`,
    } as CSSProperties,
    handles: (
      <>
        <ResizeHandle
          className="tool-size-handle"
          label={translate("工具卡片宽度")}
          value={width}
          min={limits.minWidth}
          max={limits.maxWidth}
          reset={TOOL_CARD_DEFAULTS.width}
          onChange={(value) =>
            setPreferred((old) => ({ ...old, width: value }))
          }
        />
        <ResizeHandle
          className="tool-size-handle"
          label={translate("工具记录高度")}
          orientation="horizontal"
          value={height}
          min={limits.minHeight}
          max={limits.maxHeight}
          reset={defaultHeight}
          onChange={(value) =>
            setPreferred((old) => ({ ...old, height: value }))
          }
        />
      </>
    ),
  };
}
