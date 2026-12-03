// Activity can fill the same available width as a long message. Recalculate
// after sidebar or viewport changes so even a maximized card stays in bounds.
export const TOOL_CARD_DEFAULTS = {
  width: 420,
  previewHeight: 84,
  expandedHeight: 240,
};
export function toolCardLimits(
  rowWidth: number,
  viewportHeight: number,
  gutter = 54,
) {
  const available = Number.isFinite(rowWidth) ? Math.max(0, rowWidth) : 0;
  const bubbleMax = Math.max(
    0,
    Math.min(
      available * 0.9,
      available - Math.max(54, Number.isFinite(gutter) ? gutter : 54),
    ),
  );
  const maxWidth = Math.floor(bubbleMax);
  const maxHeight = Math.max(
    80,
    Math.floor(
      Math.min(
        420,
        (Number.isFinite(viewportHeight) ? viewportHeight : 600) * 0.5,
      ),
    ),
  );
  return {
    minWidth: Math.min(240, maxWidth),
    maxWidth,
    minHeight: 80,
    maxHeight,
  };
}
