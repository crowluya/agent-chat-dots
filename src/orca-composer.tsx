import { ComposerMore } from "./chat-controls";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { t } from "./i18n";
import { Icon } from "./ui";
import {
  MAX_ORCA_GOAL_LENGTH,
  orcaGoalCommand,
  type OrcaBot,
  type OrcaDraft,
  type OrcaQueuedDraft,
  type OrcaRoomSnapshot,
} from "./orca-chat-model";
import { OrcaAvatar } from "./orca-identity";
import { OrcaFiles } from "./orca-composer-controls";
import {
  useChatCompletion,
  type CompletionContext,
} from "./use-chat-completion";
import type { ChatInputHistory } from "./chat-input-history";
import { useChatInputHistory } from "./use-chat-input-history";

export type OrcaQueueAction =
  "queue-send" | "queue-remove" | "queue-resume" | "queue-move";

export function OrcaComposer({
  workspace,
  completionContext,
  inputHistory,
  draft,
  room,
  disabled,
  busy,
  sending,
  issue,
  goalMode,
  goalBusy,
  goalControl,
  goalBanner,
  quoteCard,
  editing,
  fileProgress,
  model,
  loadFile,
  thumbnail,
  canAttach,
  onAttach,
  onRemoveFile,
  onEdit,
  onCancelEdit,
  onSaveEdit,
  onChange,
  onSend,
  onStop,
  onQueue,
}: {
  workspace: string;
  completionContext?: CompletionContext;
  inputHistory?: ChatInputHistory;
  draft: OrcaDraft;
  room?: OrcaRoomSnapshot;
  disabled: boolean;
  busy: boolean;
  sending: boolean;
  issue: string;
  goalMode: boolean;
  goalBusy: boolean;
  goalControl?: ReactNode;
  goalBanner?: ReactNode;
  quoteCard?: ReactNode;
  editing?: string;
  fileProgress?: { name: string; percent: number };
  model?: ReactNode;
  loadFile: (id: string) => Promise<string>;
  thumbnail: (id: string) => string | undefined;
  canAttach: boolean;
  onAttach: (files: File[]) => void;
  onRemoveFile: (id: string) => void;
  onEdit: (draft: OrcaQueuedDraft) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onChange: (text: string) => void;
  onSend: (delivery: "queue" | "steer") => void;
  onStop?: () => void;
  onQueue: (
    action: OrcaQueueAction,
    id?: string,
    beforeMessageId?: string | null,
  ) => void;
}) {
  const editor = useRef<HTMLTextAreaElement>(null);
  const ghostContent = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const dragged = useRef<string | undefined>(undefined);
  const touchStart = useRef<number | undefined>(undefined);
  const touchDrop = useRef<{ id: string; after: boolean } | undefined>(
    undefined,
  );
  const [drop, setDrop] = useState<{ id: string; after: boolean }>();
  const composing = useRef(false);
  const nextCaret = useRef<number | undefined>(undefined);
  const [mention, setMention] = useState<{
    start: number;
    end: number;
    query: string;
  }>();
  const [highlight, setHighlight] = useState(0);
  const [focused, setFocused] = useState(false);
  const [atEnd, setAtEnd] = useState(false);
  const [ime, setIme] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const preference = "acs-chat-completion:" + (completionContext?.scope || "");
  const [completionPreference, setCompletionPreference] = useState<{
    key: string;
    enabled: boolean;
  }>();
  const completionEnabled =
    completionPreference?.key === preference
      ? completionPreference.enabled
      : (() => {
          try {
            return sessionStorage.getItem(preference) !== "off";
          } catch {
            return true;
          }
        })();
  const awaiting = !!(draft.requestId || draft.messageId);
  const readOnly = busy || awaiting;
  const canSend =
    !disabled &&
    !busy &&
    !sending &&
    !fileProgress &&
    Boolean(draft.text.trim() || draft.files?.length);
  const goalInput =
    goalMode ||
    (!editing &&
      !draft.quote &&
      room?.goalRevision !== undefined &&
      Boolean(orcaGoalCommand(draft.text)));
  const canAdd = canAttach && !goalInput && !readOnly && !fileProgress;
  const history = useChatInputHistory(
    disabled || readOnly || sending || fileProgress || editing || goalMode
      ? undefined
      : inputHistory,
  );
  const queue = room?.queued || [];
  const steer = room?.queueSupported && room.working;
  const reorder =
    !busy &&
    !editing &&
    room?.queueMove &&
    queue.filter((entry) => !entry.steering).length > 1;
  const members = room?.members || [];
  const choices = mention
    ? members.filter((bot) =>
        bot.name.toLowerCase().includes(mention.query.toLowerCase()),
      )
    : [];
  const picking = choices.length > 0 && !readOnly;
  const slot = Math.min(highlight, choices.length - 1);
  const completion = useChatCompletion(
    completionContext,
    workspace,
    draft.text,
    completionEnabled &&
      !goalInput &&
      focused &&
      atEnd &&
      !ime &&
      !picking &&
      !readOnly &&
      !disabled &&
      !editing &&
      !sending &&
      !fileProgress,
  );

  function updateCaret(node: HTMLTextAreaElement) {
    setAtEnd(
      node.selectionStart === node.value.length &&
        node.selectionEnd === node.value.length,
    );
  }

  function acceptCompletion() {
    const node = editor.current;
    if (
      !node ||
      !completion.suffix ||
      node.selectionStart !== node.value.length ||
      node.selectionEnd !== node.value.length
    )
      return false;
    const accepted = insert(
      completion.suffix,
      draft.text.length,
      draft.text.length,
    );
    if (accepted === undefined) return false;
    completion.dismiss();
    return true;
  }

  const acceptPunctuation = useEffectEvent((event: InputEvent) => {
    if (
      event.cancelable &&
      !event.isComposing &&
      !composing.current &&
      event.inputType === "insertText" &&
      event.data === "！" &&
      acceptCompletion()
    )
      event.preventDefault();
  });
  useEffect(() => {
    const node = editor.current;
    if (!node) return;
    const listener = (event: Event) => acceptPunctuation(event as InputEvent);
    node.addEventListener("beforeinput", listener);
    return () => node.removeEventListener("beforeinput", listener);
  }, []);

  useLayoutEffect(() => {
    const node = editor.current;
    if (!node) return;
    node.style.height = "0px";
    let height = node.scrollHeight;
    if (ghostContent.current) {
      const { paddingTop, paddingBottom } = getComputedStyle(node);
      height = Math.max(
        height,
        ghostContent.current.scrollHeight +
          parseFloat(paddingTop) +
          parseFloat(paddingBottom),
      );
    }
    node.style.height = height + "px";
    if (nextCaret.current !== undefined) {
      node.setSelectionRange(nextCaret.current, nextCaret.current);
      nextCaret.current = undefined;
    }
    updateCaret(node);
    setScrollTop(node.scrollTop);
  }, [draft.text, completion.suffix]);
  useLayoutEffect(() => {
    if (editing || goalMode) editor.current?.focus();
  }, [editing, goalMode]);

  function readMention(text: string, caret: number) {
    const match = members.length
      ? /(^|\s)@([^@\n]*)$/.exec(text.slice(0, caret))
      : null;
    setMention(
      match
        ? { start: match.index + match[1].length, end: caret, query: match[2] }
        : undefined,
    );
    setHighlight(0);
  }

  function insert(text: string, start: number, end: number) {
    const final = draft.text.slice(0, start) + text + draft.text.slice(end);
    if (final.length > 18000) return;
    history.reset();
    editor.current?.focus();
    if (final === draft.text) {
      editor.current?.setSelectionRange(
        start + text.length,
        start + text.length,
      );
    } else {
      nextCaret.current = start + text.length;
      onChange(final);
    }
    return final;
  }

  function selectBot(bot: OrcaBot) {
    if (!mention) return;
    const token = "@" + bot.name;
    const rest = draft.text.slice(mention.end);
    const suffix = bot.name.slice(mention.query.length);
    const end =
      suffix &&
      bot.name.toLowerCase().startsWith(mention.query.toLowerCase()) &&
      rest.toLowerCase().startsWith(suffix.toLowerCase())
        ? mention.end + suffix.length
        : mention.end;
    insert(
      token + (/^\s/.test(draft.text.slice(end)) ? "" : " "),
      mention.start,
      end,
    );
    setMention(undefined);
  }

  function send(delivery: "queue" | "steer") {
    if (!canSend) return;
    history.reset();
    setMention(undefined);
    if (editing) onSaveEdit();
    else onSend(delivery);
  }

  function move(sourceId: string, targetId: string, after: boolean) {
    if (!reorder || sourceId === targetId) return;
    const others = queue.filter(
      (entry) => !entry.steering && entry.id !== sourceId,
    );
    const target = others.findIndex((entry) => entry.id === targetId);
    if (target === -1) return;
    onQueue(
      "queue-move",
      sourceId,
      others[target + (after ? 1 : 0)]?.id ?? null,
    );
  }

  return (
    <form
      className="orca-composer"
      onSubmit={(event) => {
        event.preventDefault();
        send("queue");
      }}
      onDragOver={(event) => {
        if (canAdd && event.dataTransfer.types.includes("Files"))
          event.preventDefault();
      }}
      onDrop={(event) => {
        if (canAdd && event.dataTransfer.files.length) {
          event.preventDefault();
          onAttach(Array.from(event.dataTransfer.files));
        }
      }}
    >
      {queue.length > 0 && (
        <div className="orca-queue" aria-label={t("排队消息")}>
          {room?.queuePaused && (
            <div className="orca-composer-toolbar">
              <span>{t("队列已暂停")}</span>
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={() => onQueue("queue-resume")}
              >
                {t("继续队列")}
              </button>
            </div>
          )}
          {queue.map((entry, index) => (
            <div
              className="orca-queue-card"
              key={entry.id}
              data-queue-id={entry.id}
              data-drop={
                drop?.id === entry.id
                  ? drop.after
                    ? "after"
                    : "before"
                  : undefined
              }
              onDragOver={(event) => {
                if (
                  !dragged.current ||
                  dragged.current === entry.id ||
                  !reorder ||
                  entry.steering
                )
                  return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                const bounds = event.currentTarget.getBoundingClientRect();
                const after = event.clientY >= bounds.top + bounds.height / 2;
                setDrop({ id: entry.id, after });
              }}
              onDrop={(event) => {
                if (!dragged.current || !drop || drop.id !== entry.id) return;
                event.preventDefault();
                move(dragged.current, entry.id, drop.after);
                dragged.current = undefined;
                setDrop(undefined);
              }}
            >
              {reorder && !entry.steering && (
                <span
                  className="orca-queue-grip"
                  title={t("拖动调整顺序")}
                  draggable
                  onDragStart={(event) => {
                    dragged.current = entry.id;
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", entry.id);
                    event.dataTransfer.setDragImage(
                      event.currentTarget.parentElement!,
                      12,
                      14,
                    );
                  }}
                  onDragEnd={() => {
                    dragged.current = undefined;
                    setDrop(undefined);
                  }}
                  onPointerDown={(event) => {
                    if (event.pointerType === "mouse") return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    touchStart.current = event.clientY;
                    touchDrop.current = undefined;
                  }}
                  onPointerMove={(event) => {
                    if (
                      touchStart.current === undefined ||
                      Math.abs(event.clientY - touchStart.current) < 5
                    )
                      return;
                    const card = document
                      .elementFromPoint(event.clientX, event.clientY)
                      ?.closest<HTMLElement>(".orca-queue-card");
                    const id = card?.dataset.queueId;
                    const candidate = queue.find((item) => item.id === id);
                    if (
                      !card ||
                      !id ||
                      id === entry.id ||
                      !candidate ||
                      candidate.steering
                    ) {
                      touchDrop.current = undefined;
                      setDrop(undefined);
                      return;
                    }
                    const box = card.getBoundingClientRect();
                    touchDrop.current = {
                      id,
                      after: event.clientY >= box.top + box.height / 2,
                    };
                    setDrop(touchDrop.current);
                  }}
                  onPointerUp={() => {
                    const target = touchDrop.current;
                    touchStart.current = undefined;
                    touchDrop.current = undefined;
                    setDrop(undefined);
                    if (target) move(entry.id, target.id, target.after);
                  }}
                  onPointerCancel={() => {
                    touchStart.current = undefined;
                    touchDrop.current = undefined;
                    setDrop(undefined);
                  }}
                >
                  ⠿
                </span>
              )}
              <span className="orca-queue-text">{entry.text}</span>
              <small>
                {t(
                  entry.steering
                    ? "正在插入"
                    : entry.paused || room?.queuePaused
                      ? "已暂停"
                      : "排队中",
                )}
              </small>
              {!entry.steering && (
                <div className="orca-queue-actions">
                  {entry.fingerprint && (
                    <button
                      type="button"
                      className="text-button"
                      disabled={busy || Boolean(editing)}
                      onClick={() => onEdit(entry)}
                    >
                      {t("编辑")}
                    </button>
                  )}
                  {reorder && (
                    <>
                      <button
                        type="button"
                        className="text-button"
                        aria-label={t("上移")}
                        disabled={
                          !queue[index - 1] || queue[index - 1].steering
                        }
                        onClick={() =>
                          move(entry.id, queue[index - 1].id, false)
                        }
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="text-button"
                        aria-label={t("下移")}
                        disabled={
                          !queue[index + 1] || queue[index + 1].steering
                        }
                        onClick={() =>
                          move(entry.id, queue[index + 1].id, true)
                        }
                      >
                        ↓
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="text-button"
                    disabled={busy || Boolean(editing)}
                    onClick={() => onQueue("queue-send", entry.id)}
                  >
                    {t("立即发送")}
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    disabled={busy || Boolean(editing)}
                    onClick={() => onQueue("queue-remove", entry.id)}
                  >
                    {t("移除")}
                  </button>
                </div>
              )}
              <OrcaFiles
                files={entry.files}
                load={loadFile}
                thumbnail={thumbnail}
              />
            </div>
          ))}
        </div>
      )}
      {goalBanner}
      {quoteCard}
      {issue && (
        <p className="orca-composer-feedback" role="alert">
          {issue}
        </p>
      )}
      {awaiting && !busy && (
        <p className="orca-composer-feedback" role="status">
          {t("发送结果待确认，再次发送会沿用原请求。")}
        </p>
      )}
      {editing && (
        <div className="orca-composer-toolbar orca-edit-banner">
          <span>{t("正在编辑排队消息")}</span>
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={onCancelEdit}
          >
            {t("取消")}
          </button>
        </div>
      )}
      <div className="orca-composer-input">
        <OrcaFiles
          files={draft.files}
          load={loadFile}
          thumbnail={thumbnail}
          onRemove={canAttach ? onRemoveFile : undefined}
          disabled={readOnly || Boolean(fileProgress)}
        />
        {fileProgress && (
          <div className="orca-attachment-progress" role="status">
            <span>{fileProgress.name}</span>
            <progress max={100} value={fileProgress.percent} />
          </div>
        )}
        {picking && (
          <div
            className="orca-mention-menu"
            id="orca-chat-mentions"
            role="listbox"
            aria-label={t("提及 Bot")}
          >
            {choices.map((bot, index) => (
              <button
                id={`orca-chat-mention-${index}`}
                key={bot.id}
                type="button"
                role="option"
                aria-selected={slot === index}
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => selectBot(bot)}
              >
                <OrcaAvatar name={bot.name} bot={bot} workspace={workspace} />@
                {bot.name}
              </button>
            ))}
          </div>
        )}
        <div className="orca-editor-frame">
          <textarea
            ref={editor}
            aria-label={t(goalMode ? "输入目标" : "输入消息")}
            aria-autocomplete={
              picking
                ? "list"
                : completionEnabled && !goalInput
                  ? "inline"
                  : undefined
            }
            aria-controls={picking ? "orca-chat-mentions" : undefined}
            aria-activedescendant={
              picking ? `orca-chat-mention-${slot}` : undefined
            }
            placeholder={
              completion.suffix
                ? undefined
                : t(
                    goalMode
                      ? "输入目标"
                      : members.length
                        ? "发送消息，输入 @ 选择成员…"
                        : "输入消息",
                  )
            }
            rows={1}
            value={draft.text}
            maxLength={goalMode ? MAX_ORCA_GOAL_LENGTH : 18000}
            readOnly={readOnly}
            onFocus={(event) => {
              setFocused(true);
              updateCaret(event.currentTarget);
            }}
            onSelect={(event) => updateCaret(event.currentTarget)}
            onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
            onChange={(event) => {
              history.reset();
              updateCaret(event.currentTarget);
              onChange(event.target.value);
              readMention(event.target.value, event.target.selectionStart);
            }}
            onPaste={(event) => {
              if (!canAdd || !event.clipboardData.files.length) return;
              event.preventDefault();
              onAttach(Array.from(event.clipboardData.files));
            }}
            onCompositionStart={() => {
              composing.current = true;
              setIme(true);
            }}
            onCompositionEnd={(event) => {
              composing.current = false;
              setIme(false);
              updateCaret(event.currentTarget);
            }}
            onBlur={() => {
              history.reset();
              composing.current = false;
              setFocused(false);
              setIme(false);
              setMention(undefined);
            }}
            onKeyDown={(event) => {
              if (
                composing.current ||
                event.nativeEvent.isComposing ||
                event.keyCode === 229
              )
                return;
              const chord = event.metaKey || event.ctrlKey;
              if (picking && !chord) {
                if (event.key === "Escape") {
                  event.preventDefault();
                  setMention(undefined);
                  return;
                }
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  setHighlight(
                    (slot +
                      (event.key === "ArrowDown" ? 1 : choices.length - 1)) %
                      choices.length,
                  );
                  return;
                }
                if (
                  (event.key === "Enter" || event.key === "Tab") &&
                  !event.shiftKey
                ) {
                  event.preventDefault();
                  selectBot(choices[slot]);
                  return;
                }
              }
              if (
                event.currentTarget.selectionStart === 0 &&
                event.currentTarget.selectionEnd === 0
              ) {
                const recalled = history.move(event, draft.text);
                if (recalled !== undefined) {
                  completion.dismiss();
                  setMention(undefined);
                  if (recalled !== draft.text) {
                    nextCaret.current = 0;
                    onChange(recalled);
                  }
                  return;
                }
              }
              if (
                !chord &&
                !event.shiftKey &&
                !event.altKey &&
                event.key === "Tab" &&
                acceptCompletion()
              ) {
                event.preventDefault();
                return;
              }
              if (event.key === "Escape" && completion.suffix) {
                event.preventDefault();
                completion.dismiss();
                return;
              }
              if (event.key !== "Enter" || event.shiftKey || event.altKey)
                return;
              event.preventDefault();
              if (
                chord &&
                !editing &&
                !draft.text.trim() &&
                !draft.files?.length &&
                steer &&
                queue[0] &&
                !queue[0].steering &&
                !busy
              )
                onQueue("queue-send", queue[0].id);
              else send(chord ? "steer" : "queue");
            }}
          />
          {completion.suffix && (
            <div className="orca-completion-overlay" aria-hidden="true">
              <div
                ref={ghostContent}
                style={{ transform: `translateY(${-scrollTop}px)` }}
              >
                <span>{draft.text}</span>
                <span className="chat-completion-ghost">
                  {completion.suffix}
                </span>
              </div>
            </div>
          )}
        </div>
        {completionContext && !goalInput && (
          <div className="chat-completion-controls orca-completion-controls">
            <button
              type="button"
              aria-pressed={completionEnabled}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => {
                const enabled = !completionEnabled;
                setCompletionPreference({ key: preference, enabled });
                completion.dismiss();
                try {
                  sessionStorage.setItem(preference, enabled ? "on" : "off");
                } catch {}
              }}
            >
              {t("AI 自动补全")}
            </button>
            {completion.suffix && (
              <button
                type="button"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => acceptCompletion()}
              >
                {t("采用建议")}
              </button>
            )}
            <span role="status">
              {completion.status === "loading"
                ? t("正在预测…")
                : completion.status === "unavailable"
                  ? t("补全暂不可用，可继续输入")
                  : completion.suffix
                    ? t("Tab 或「！」接受 · Esc 取消")
                    : ""}
            </span>
          </div>
        )}
        <div className="orca-composer-toolbar">
          {canAttach && (
            <>
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                onChange={(event) => {
                  onAttach(Array.from(event.target.files || []));
                  event.target.value = "";
                }}
              />
              <ComposerMore input={fileInput} disabled={!canAdd} />
            </>
          )}
          {members.length > 0 && (
            <button
              type="button"
              className="icon-button"
              title={t("提及 Bot")}
              aria-label={t("提及 Bot")}
              disabled={readOnly}
              onClick={() => {
                const start =
                  editor.current?.selectionStart ?? draft.text.length;
                const end = editor.current?.selectionEnd ?? start;
                const prefix =
                  start && !/\s/.test(draft.text[start - 1]) ? " " : "";
                const result = insert(prefix + "@", start, end);
                if (result !== undefined)
                  readMention(result, start + prefix.length + 1);
              }}
            >
              @
            </button>
          )}
          <span className="orca-composer-shortcut">
            {t("Enter 发送 · Shift + Enter 换行")}
          </span>
          {!editing && goalControl}
          {!editing && model}
          {!editing && !goalInput && steer && (
            <button
              type="button"
              className="button orca-run-action"
              title={t("插入当前回复")}
              aria-label={t("插入当前回复")}
              disabled={!canSend || awaiting}
              onClick={() => send("steer")}
            >
              <Icon name="arrow" size={16} />
              <span>{t("插入当前回复")}</span>
            </button>
          )}
          {!editing && onStop && (
            <button
              type="button"
              className="button orca-run-action"
              title={t("停止")}
              aria-label={t("停止")}
              disabled={busy}
              onClick={onStop}
            >
              <Icon name="stop" size={16} />
              <span>{t("停止")}</span>
            </button>
          )}
          <button className="button primary" type="submit" data-empty={!draft.text.trim() && !draft.files?.length && !editing && !sending && !goalMode && !awaiting} disabled={!canSend}>
            <Icon name="send" size={16} />
            {t(
              goalBusy
                ? "正在更新目标…"
                : goalMode
                  ? "设定目标"
                  : editing
                    ? "保存"
                    : sending
                      ? "正在发送…"
                      : awaiting
                        ? "重试发送"
                        : steer
                          ? "加入队列"
                          : "发送",
            )}
          </button>
        </div>
      </div>
    </form>
  );
}
