import { appendedMessages } from "./messenger.ts";
import { t as translate } from "./i18n.ts";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "./ui";
import { dateLabel } from "./api";
import { messagePreview } from "./chat-model";

export type HistoryPoint = { id: string; content: string; created_at: string };

/** Navigation over already authorized, loaded messages; never fetches history. */
export function ChatHistoryFrame({
  children,
  scrollRef,
  following,
  messageIds,
  points,
  bottomThreshold = 120,
}: {
  children: ReactNode;
  scrollRef: RefObject<HTMLDivElement | null>;
  following: RefObject<boolean>;
  messageIds: string[];
  points: HistoryPoint[];
  bottomThreshold?: number;
}) {
  const latest = useRef(points);
  latest.current = points;
  const rail = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ away: false, long: false, active: 0 });
  const tail = useRef<string | undefined>(undefined);
  const [arrivals, setArrivals] = useState(0);
  useEffect(() => {
    const n = appendedMessages(messageIds, tail.current);
    tail.current = messageIds.at(-1);
    if (!view.away) setArrivals(0);
    else if (n) setArrivals(value => value + n);
  }, [view.away, messageIds]);
  const [preview, setPreview] = useState<number | null>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const keys = points.map((p) => p.id).join(":");
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let frame = 0,
      disposed = false;
    const update = () => {
      frame = 0;
      if (disposed) return;
      const rect = el.getBoundingClientRect(),
        ids = new Set(latest.current.map((p) => p.id));
      const nodes = Array.from(
        el.querySelectorAll<HTMLElement>("[data-message-id]"),
      ).filter((node) => ids.has(node.dataset.messageId!));
      let active = 0;
      for (const node of nodes) {
        if (node.getBoundingClientRect().top <= rect.top + rect.height * 0.3)
          active = latest.current.findIndex(
            (p) => p.id === node.dataset.messageId,
          );
      }
      const next = {
        away:
          el.scrollHeight - el.scrollTop - el.clientHeight > bottomThreshold,
        long:
          latest.current.length >= 3 && el.scrollHeight > el.clientHeight * 1.4,
        active: Math.max(0, active),
      };
      setView((old) =>
        old.away === next.away &&
        old.long === next.long &&
        old.active === next.active
          ? old
          : next,
      );
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const resize = new ResizeObserver(() => {
      if (following.current)
        el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
      schedule();
    });
    const observe = () => {
      resize.disconnect();
      resize.observe(el);
      el.querySelectorAll(".message").forEach((node) => resize.observe(node));
    };
    const mutation = new MutationObserver((records) => {
      if (records.some((r) => r.type === "childList")) observe();
      schedule();
    });
    observe();
    mutation.observe(el, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    const resized = () => {
      setPreview(null);
      schedule();
    };
    el.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", resized);
    schedule();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
      el.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", resized);
    };
  }, [scrollRef, following, keys, bottomThreshold]);
  useEffect(() => setPreview(null), [keys]);
  const show = (index: number) => {
    const el = rail.current;
    if (!el || !points.length) return;
    index = Math.max(0, Math.min(points.length - 1, index));
    const rect = el.getBoundingClientRect();
    setPosition({
      left: Math.max(8, rect.left - 296),
      top: Math.max(
        8,
        Math.min(
          window.innerHeight - 190,
          rect.top + ((index + 0.5) * rect.height) / points.length - 36,
        ),
      ),
    });
    setPreview(index);
  };
  const locate = (index: number) => {
    const el = scrollRef.current,
      point = points[index];
    if (!el || !point) return;
    const node = Array.from(
      el.querySelectorAll<HTMLElement>("[data-message-id]"),
    ).find((node) => node.dataset.messageId === point.id);
    if (!node) return;
    following.current = false;
    el.scrollTo({
      top:
        node.getBoundingClientRect().top -
        el.getBoundingClientRect().top +
        el.scrollTop -
        16,
      behavior: "instant",
    });
    show(index);
  };
  const fromY = (y: number) => {
    const rect = rail.current!.getBoundingClientRect();
    const style = getComputedStyle(rail.current!),
      top = parseFloat(style.paddingTop),
      bottom = parseFloat(style.paddingBottom);
    return Math.max(
      0,
      Math.min(
        points.length - 1,
        Math.floor(
          ((y - rect.top - top) / Math.max(1, rect.height - top - bottom)) *
            points.length,
        ),
      ),
    );
  };
  const markerCount = Math.min(40, points.length);
  const markerIndices = Array.from({ length: markerCount }, (_, i) =>
    markerCount <= 1
      ? 0
      : Math.round((i * (points.length - 1)) / (markerCount - 1)),
  );
  const nearestMarker = (index: number) =>
    markerCount <= 1
      ? 0
      : Math.round((index * (markerCount - 1)) / (points.length - 1));
  const selected = Math.min(points.length - 1, preview ?? view.active),
    point = points[selected];
  const summary = (p: HistoryPoint) =>
    Array.from(messagePreview(p.content) || translate("图片或附件消息"))
      .slice(0, 180)
      .join("");
  return (
    <div className="chat-history-frame">
      {children}
      {view.away && (
        <button
          type="button"
          className="chat-jump-latest"
          aria-label={arrivals ? translate("{0} 条新消息", [arrivals]) : translate("回到最新消息")}
          title={translate("回到最新消息")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const el = scrollRef.current;
            if (el) {
              following.current = true;
              el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
            }
            setPreview(null);
          }}
        >
          <Icon name="down" size={20} />
          {arrivals > 0 && <span>{translate("{0} 条新消息", [arrivals])}</span>}
        </button>
      )}
      {view.long && points.length >= 3 && (
        <div
          ref={rail}
          className="chat-message-rail"
          style={{
            height: `min(62%, ${Math.min(240, Math.max(44, markerCount * 8 + 20))}px)`,
          }}
          role="slider"
          tabIndex={0}
          aria-label={translate("对话导航：已加载的提问")}
          aria-orientation="vertical"
          aria-valuemin={1}
          aria-valuemax={points.length}
          aria-valuenow={selected + 1}
          aria-valuetext={
            point
              ? translate("第 {0} 条提问：{1}", [selected + 1, summary(point)])
              : ""
          }
          onFocus={() => show(view.active)}
          onBlur={() => setPreview(null)}
          onPointerMove={(e) => show(fromY(e.clientY))}
          onPointerLeave={(e) => {
            if (document.activeElement !== e.currentTarget) setPreview(null);
          }}
          onPointerDown={(e) => {
            e.preventDefault();
            e.currentTarget.focus({ preventScroll: true });
            e.currentTarget.setPointerCapture(e.pointerId);
            show(fromY(e.clientY));
          }}
          onPointerUp={(e) => {
            locate(fromY(e.clientY));
            e.currentTarget.releasePointerCapture(e.pointerId);
          }}
          onPointerCancel={() => setPreview(null)}
          onClick={(e) => {
            if (e.detail === 0) locate(selected);
          }}
          onKeyDown={(e) => {
            const index =
              e.key === "Home"
                ? 0
                : e.key === "End"
                  ? points.length - 1
                  : e.key === "ArrowDown" || e.key === "ArrowRight"
                    ? Math.min(points.length - 1, selected + 1)
                    : e.key === "ArrowUp" || e.key === "ArrowLeft"
                      ? Math.max(0, selected - 1)
                      : selected;
            if (
              [
                "Home",
                "End",
                "ArrowDown",
                "ArrowRight",
                "ArrowUp",
                "ArrowLeft",
                "Enter",
                " ",
              ].includes(e.key)
            ) {
              e.preventDefault();
              locate(index);
            }
            if (e.key === "Escape") {
              e.preventDefault();
              setPreview(null);
            }
          }}
        >
          {markerIndices.map((index, i) => (
            <span
              aria-hidden="true"
              key={points[index].id}
              className={`chat-rail-tick ${i === nearestMarker(view.active) ? "is-current" : ""} ${preview !== null && i === nearestMarker(preview) ? "is-preview" : ""}`}
            />
          ))}
        </div>
      )}
      {view.long &&
        points.length >= 3 &&
        preview !== null &&
        point &&
        createPortal(
          <aside className="chat-rail-preview" role="tooltip" style={position}>
            <header>
              <strong>
                {translate("第")}
                {selected + 1} {translate("条提问")}
              </strong>
              <time>{dateLabel(point.created_at, true)}</time>
            </header>
            <p>{summary(point)}</p>
            <small>{translate("点击定位 · 仅显示已加载的提问")}</small>
          </aside>,
          document.body,
        )}
    </div>
  );
}
