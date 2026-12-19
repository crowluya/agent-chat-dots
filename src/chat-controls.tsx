import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
  type TouchEvent,
} from "react";
import { Image as Photo } from "lucide-react";
import { getTheme, subscribeTheme } from "./theme";
import { Icon, Modal, SearchBox } from "./ui";
import { copyText, dateLabel } from "./api";
import { getLocale, t } from "./i18n.ts";
import { portableText, showMessageTime, swipeStep } from "./messenger.ts";

export function MessageTime({
  at,
  previous,
}: {
  at?: string;
  previous?: string;
}) {
  const whatsapp = useContext(Forwarding)?.whatsapp;
  if (!at || !showMessageTime(at, previous)) return null;
  if (
    whatsapp &&
    previous &&
    new Date(at).toDateString() === new Date(previous).toDateString()
  )
    return null;
  return (
    <div className="group-time-divider">
      <time dateTime={at}>
        {whatsapp
          ? new Date(at).toLocaleDateString(getLocale())
          : dateLabel(
              at,
              new Date(at).toDateString() !== new Date().toDateString(),
            )}
      </time>
    </div>
  );
}

type Destination = { path: string; title: string };
type Forward = { path: string; text: string };
const Forwarding = createContext<{
  whatsapp: boolean;
  targets: () => Destination[];
  draft?: Forward;
  choose: (draft?: Forward) => void;
  notify: (text: string) => void;
} | null>(null);

function findButton(target: EventTarget) {
  if (
    !(target instanceof Element) ||
    target.closest(
      "button,a,summary,input,textarea,pre,code,dialog,[contenteditable=true]",
    )
  )
    return;
  return target
    .closest(".message,.orca-message-row")
    ?.querySelector<HTMLButtonElement>(".message-options");
}
export function ChatSurface({
  children,
  path,
  go,
  targets,
  notify,
}: {
  children: ReactNode;
  path: string;
  go: (path: string) => void;
  targets: () => Destination[];
  notify: (text: string) => void;
}) {
  const whatsapp =
    useSyncExternalStore(subscribeTheme, getTheme, getTheme) === "whatsapp";
  const [pending, setPending] = useState<Forward>();
  const timer = useRef<number | undefined>(undefined);
  const start = useRef([0, 0]);
  const pressed = useRef(false);
  // A swipe uses the same quote action as the menu, including writable/attachment checks.
  const swipe = useRef<{
    x: number;
    y: number;
    button: HTMLButtonElement;
  } | null>(null);
  function resetSwipe() {
    swipe.current?.button.removeAttribute("data-ready");
    swipe.current = null;
  }
  function canReply(touch: TouchEvent["changedTouches"][number]) {
    const drag = swipe.current;
    return (
      drag &&
      touch.clientX - drag.x >= 60 &&
      Math.abs(touch.clientY - drag.y) < 30
    );
  }
  function cancel() {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }
  useEffect(() => cancel, []);
  useEffect(() => {
    setPending((old) => (old?.path === path ? old : undefined));
  }, [path]);
  return (
    <Forwarding.Provider
      value={{
        whatsapp,
        targets,
        notify,
        draft: pending?.path === path ? pending : undefined,
        choose(next) {
          setPending(next);
          if (next && next.path !== path) go(next.path);
        },
      }}
    >
      <main
        id="main-content"
        onTouchStart={(e) => {
          resetSwipe();
          if (e.touches.length !== 1) return;
          const touch = e.touches[0];
          // Leave browser back gestures, selections and horizontally scrollable content alone.
          if (
            touch.clientX < 24 ||
            !(e.target instanceof Element) ||
            !e.target.closest(".bubble,.orca-message") ||
            e.target.closest("table,pre,code") ||
            window.getSelection()?.toString()
          )
            return;
          const button = findButton(
            e.target,
          )?.parentElement?.querySelector<HTMLButtonElement>(
            ".group-quote-action, .quick-reply",
          );
          if (button)
            swipe.current = { x: touch.clientX, y: touch.clientY, button };
        }}
        onTouchMove={(e) => {
          const drag = swipe.current;
          if (!drag) return;
          const touch = e.touches[0];
          if (
            e.touches.length !== 1 ||
            Math.abs(touch.clientY - drag.y) >= 30 ||
            touch.clientX < drag.x - 10
          ) {
            resetSwipe();
            return;
          }
          if (touch.clientX - drag.x > 10) cancel();
          drag.button.toggleAttribute("data-ready", !!canReply(touch));
        }}
        onTouchCancel={resetSwipe}
        onTouchEnd={(e) => {
          const button = swipe.current?.button;
          const reply =
            button?.isConnected &&
            !pressed.current &&
            canReply(e.changedTouches[0]);
          resetSwipe();
          if (reply && button) {
            cancel();
            pressed.current = true;
            button.click();
          }
        }}
        onContextMenu={(e) => {
          const button = findButton(e.target);
          if (
            !button ||
            (e.nativeEvent instanceof PointerEvent &&
              e.nativeEvent.pointerType === "mouse" &&
              window.getSelection()?.toString())
          )
            return;
          e.preventDefault();
          cancel();
          if (
            e.nativeEvent instanceof PointerEvent &&
            e.nativeEvent.pointerType === "touch"
          )
            pressed.current = true;
          button.click();
        }}
        // Touch release can synthesize a click on the newly opened dialog backdrop.
        onClickCapture={(e) => {
          if (pressed.current && e.detail > 0) {
            e.preventDefault();
            e.stopPropagation();
            pressed.current = false;
          }
        }}
        onPointerDown={(e) => {
          pressed.current = false;
          cancel();
          if (e.pointerType !== "touch" || !e.isPrimary) return;
          const button = findButton(e.target);
          if (!button) return;
          start.current = [e.clientX, e.clientY];
          timer.current = window.setTimeout(() => {
            if (button.isConnected) {
              pressed.current = true;
              window.getSelection()?.removeAllRanges();
              button.click();
            }
          }, 500);
        }}
        onPointerMove={(e) => {
          if (
            timer.current !== undefined &&
            Math.hypot(
              start.current[0] - e.clientX,
              start.current[1] - e.clientY,
            ) > 10
          )
            cancel();
        }}
        onPointerCancel={cancel}
        onPointerUp={cancel}
      >
        {children}
      </main>
    </Forwarding.Provider>
  );
}

const clock = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
export function BubbleClock({ at }: { at?: string }) {
  const enabled = useContext(Forwarding)?.whatsapp;
  if (!enabled || !at) return null;
  const timestamp = Date.parse(at);
  return Number.isFinite(timestamp) ? (
    <time className="bubble-clock" dateTime={at}>
      {clock.format(timestamp)}
    </time>
  ) : null;
}

export function MessageOptions({
  text,
  quote,
  groupSpeaker,
}: {
  text: string;
  quote?: () => void;
  groupSpeaker?: string;
}) {
  const ctx = useContext(Forwarding);
  const [menu, show] = useState<"actions" | "forward">();
  const [query, search] = useState("");
  if (!ctx || (!text.trim() && !quote)) return null;
  function close() {
    show(undefined);
    search("");
  }
  const transferable = menu ? portableText(text) : "";
  const matches =
    menu === "forward"
      ? ctx
          .targets()
          .filter((row) =>
            row.title.toLowerCase().includes(query.trim().toLowerCase()),
          )
      : [];
  return (
    <>
      <button
        type="button"
        className="message-options"
        aria-label={t("消息操作")}
        onClick={() => show("actions")}
      >
        <Icon name="more" size={17} />
      </button>
      {quote && groupSpeaker !== undefined ? (
        <button
          type="button"
          className="group-quote-action"
          aria-label={t("引用{0}的消息", [groupSpeaker])}
          onClick={quote}
        >
          <Icon name="reply" size={15} />
          {t("引用")}
        </button>
      ) : (
        ctx.whatsapp &&
        quote && (
          <button
            type="button"
            className="quick-reply"
            aria-label={t("引用")}
            title={t("引用")}
            onClick={quote}
          >
            <Icon name="reply" size={17} />
          </button>
        )
      )}
      {menu && (
        <Modal
          className="chat-action-sheet"
          title={menu === "actions" ? t("消息操作") : t("转发文字到")}
          onClose={close}
        >
          {menu === "actions" ? (
            <div className="chat-action-list">
              {text.trim() && (
                <button
                  type="button"
                  onClick={() => {
                    close();
                    void copyText(text).then(
                      () => ctx.notify(t("已复制消息")),
                      () => ctx.notify(t("复制失败，请手动选择文本。")),
                    );
                  }}
                >
                  <Icon name="copy" />
                  {t("复制")}
                </button>
              )}
              {quote && (
                <button
                  type="button"
                  onClick={() => {
                    close();
                    quote();
                  }}
                >
                  <Icon name="reply" />
                  {t("引用")}
                </button>
              )}
              {transferable && (
                <button type="button" onClick={() => show("forward")}>
                  <Icon name="send" />
                  {t("转发")}
                </button>
              )}
            </div>
          ) : (
            <>
              <p>{t("仅转发文字，确认后手动发送")}</p>
              <SearchBox value={query} onChange={search} />
              <div className="forward-targets">
                {!matches.length && <p>{t("没有匹配的会话")}</p>}
                {matches.map((row) => (
                  <button
                    type="button"
                    key={row.path}
                    onClick={() => {
                      close();
                      ctx.choose({ path: row.path, text: transferable });
                    }}
                  >
                    {row.title}
                  </button>
                ))}
              </div>
            </>
          )}
        </Modal>
      )}
    </>
  );
}

export function ForwardDraft({ append }: { append: (text: string) => void }) {
  const ctx = useContext(Forwarding);
  if (!ctx?.draft) return null;
  const { text } = ctx.draft;
  return (
    <div className="forward-draft">
      <span>{text}</span>
      <button
        type="button"
        onClick={() => {
          append(text);
          ctx.choose();
        }}
      >
        {t("放入输入框")}
      </button>
      <button type="button" onClick={() => ctx.choose()}>
        {t("取消")}
      </button>
    </div>
  );
}

export function ComposerMore({
  input,
  disabled,
  children,
}: {
  input: RefObject<HTMLInputElement | null>;
  disabled?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const theme = useSyncExternalStore(subscribeTheme, getTheme, getTheme);
  function pick(accept: string) {
    const el = input.current;
    if (!el) return;
    el.accept = accept;
    el.click();
    setOpen(false);
  }
  return (
    <>
      {theme === "qq" && (
        <button
          type="button"
          className="icon-button quick-photo"
          title={t("图片")}
          aria-label={t("图片")}
          disabled={disabled}
          onClick={() => pick("image/*")}
        >
          <Photo size={21} strokeWidth={1.7} aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        className="icon-button composer-more"
        title={t("添加附件")}
        aria-label={t("添加附件")}
        disabled={disabled && !children}
        onClick={() => setOpen(true)}
      >
        <Icon name={theme === "whatsapp" ? "paperclip" : "plus"} />
      </button>
      {open && (
        <Modal
          title={t("更多操作")}
          className="chat-action-sheet"
          onClose={() => setOpen(false)}
        >
          <div
            className="chat-action-list"
            onClick={(e) => {
              if ((e.target as Element).closest("button")) setOpen(false);
            }}
          >
            <button
              type="button"
              disabled={disabled}
              onClick={() => pick("image/*")}
            >
              <Icon name="paperclip" />
              {t("图片")}
            </button>
            <button type="button" disabled={disabled} onClick={() => pick("")}>
              <Icon name="file" />
              {t("文件")}
            </button>
            {children}
          </div>
        </Modal>
      )}
    </>
  );
}

export function useGallery<T extends { id: string }>(
  items: T[],
  id: string | undefined,
  zoom: boolean,
  open?: (item: T) => void,
) {
  const start = useRef<number[] | null>(null);
  const images = Array.from(
    new Map(items.map((item) => [item.id, item])).values(),
  );
  const index = images.findIndex((item) => item.id === id);
  if (!open || index < 0 || images.length < 2) return {};
  function move(step: number) {
    const item = images[index + step];
    if (item && step) open?.(item);
  }
  return {
    gestures: {
      onTouchStart(e: TouchEvent) {
        const p = e.touches[0];
        start.current =
          !zoom && e.touches.length === 1 ? [p.clientX, p.clientY] : null;
      },
      onTouchEnd(e: TouchEvent) {
        const origin = start.current;
        start.current = null;
        if (!origin || zoom) return;
        const p = e.changedTouches[0];
        move(swipeStep(p.clientX - origin[0], p.clientY - origin[1]));
      },
      onTouchCancel() {
        start.current = null;
      },
    },
    controls: (
      <div className="gallery-steps">
        <button
          type="button"
          aria-label={t("上一张")}
          disabled={!index}
          onClick={() => move(-1)}
        >
          ‹
        </button>
        <span aria-live="polite">
          {index + 1} / {images.length}
        </span>
        <button
          type="button"
          aria-label={t("下一张")}
          disabled={index === images.length - 1}
          onClick={() => move(1)}
        >
          ›
        </button>
      </div>
    ),
  };
}
