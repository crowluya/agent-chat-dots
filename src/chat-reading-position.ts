export type ReadingPosition = {
  following: boolean;
  anchor?: string;
  offset: number;
  scrollTop: number;
};

export function captureReadingPosition(
  el: HTMLElement,
  following: boolean,
): ReadingPosition {
  const top = el.getBoundingClientRect().top;
  const anchor = Array.from(
    el.querySelectorAll<HTMLElement>("[data-message-id]"),
  ).find(
    (node) =>
      node.dataset.messageId && node.getBoundingClientRect().bottom > top,
  );
  return {
    following,
    anchor: anchor?.dataset.messageId,
    offset: anchor ? anchor.getBoundingClientRect().top - top : 0,
    scrollTop: el.scrollTop,
  };
}

export function restoreReadingPosition(
  el: HTMLElement,
  position: ReadingPosition,
) {
  if (position.following) {
    el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
    return true;
  }
  const anchor =
    position.anchor &&
    Array.from(el.querySelectorAll<HTMLElement>("[data-message-id]")).find(
      (node) => node.dataset.messageId === position.anchor,
    );
  if (anchor) {
    el.scrollTo({
      top:
        el.scrollTop +
        anchor.getBoundingClientRect().top -
        el.getBoundingClientRect().top -
        position.offset,
      behavior: "instant",
    });
    return true;
  }
  // The bounded message snapshot may no longer contain an older anchor.
  // Do not pretend a raw pixel offset still identifies that message.
  if (position.anchor) return false;
  el.scrollTo({ top: position.scrollTop, behavior: "instant" });
  return true;
}
