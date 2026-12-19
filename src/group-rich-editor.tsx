import {
  useChatCompletion,
  type CompletionContext,
} from "./use-chat-completion";
import { useChatInputHistory } from "./use-chat-input-history";
import type { ChatInputHistory } from "./chat-input-history";
import { t as translate } from "./i18n.ts";
import {
  forwardRef,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Agent, Attachment } from "./api";
import {
  groupMentionKey,
  groupMentionTarget,
  isOrcaMemberKey,
} from "./group-members";
import { createPortal } from "react-dom";
import { useFile } from "./attachment-preview";
import {
  imageReference,
  imageParts,
  inlineImageIDs,
  removeImageReference,
} from "./inline-attachments";

function ComposerImage({
  file,
  workspace,
  remove,
  locked = false,
}: {
  file: Attachment;
  workspace: string;
  remove: () => void;
  locked?: boolean;
}) {
  const image = useFile(file, workspace, true, true, 0, true);
  return (
    <span className="composer-image-content">
      {image.value ? (
        <img src={image.value} alt={file.filename} />
      ) : (
        <span role={image.error ? "alert" : "status"}>
          {image.error || translate("加载图片…")}
        </span>
      )}
      <span className="composer-image-name">{file.filename}</span>
      <button
        type="button"
        aria-label={translate("移除{0}", [file.filename])}
        onMouseDown={(e) => e.preventDefault()}
        onClick={remove}
        disabled={locked}
      >
        ×
      </button>
      {image.value && (
        <span className="composer-image-full">
          <img
            src={image.value}
            alt={translate("预览：{0}", [file.filename])}
          />
        </span>
      )}
    </span>
  );
}
function imageChip(file: Attachment) {
  const chip = document.createElement("span");
  chip.contentEditable = "false";
  chip.className = "composer-inline-image";
  chip.dataset.imageId = file.id;
  chip.dataset.imageName = file.filename;
  return chip;
}

export type RichEditorHandle = {
  focus: () => void;
  insertFiles: (files: File[]) => void;
  insertText: (text: string) => void;
  format: (command: "bold" | "italic" | "insertUnorderedList") => void;
};

// Store portable Markdown, never HTML from the clipboard or the browser DOM.
export function editorMarkdown(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent || "";
  if (!(node instanceof HTMLElement)) return "";
  if (node.dataset.pendingImage || node.dataset.completionGhost) return "";
  if (node.dataset.imageId)
    return imageReference({
      id: node.dataset.imageId,
      filename: node.dataset.imageName || translate("图片"),
    } as Attachment);
  if (node.dataset.agentId)
    return `[@${(node.textContent || "").replace(/^@/, "").replace(/[\[\]\\\n]/g, "")}](${groupMentionTarget(node.dataset.agentId)})`;
  if (node.tagName === "BR") return "\n";
  const text = Array.from(node.childNodes).map(editorMarkdown).join("");
  if (["B", "STRONG"].includes(node.tagName)) return text ? `**${text}**` : "";
  if (["I", "EM"].includes(node.tagName)) return text ? `*${text}*` : "";
  if (node.tagName === "CODE") return `\`${text}\``;
  if (node.tagName === "LI") return `- ${text.replace(/\n$/, "")}\n`;
  if (["DIV", "P", "UL", "OL"].includes(node.tagName))
    return (node.previousSibling ? "\n" : "") + text;
  return text;
}
function loadMarkdown(
  root: HTMLElement,
  value: string,
  agents: Agent[],
  files: Attachment[],
) {
  root.replaceChildren();
  const inline = (parent: Node, text: string) => {
    const parts = imageParts(text, files);
    if (parts.some((p) => "file" in p)) {
      for (const part of parts) {
        if ("file" in part) parent.appendChild(imageChip(part.file));
        else inline(parent, part.text);
      }
      return;
    }
    const pattern =
      /\[@([^\]\n]+)\]\(mention:\/\/((?:agent|orca-bot)\/[a-f0-9-]{36})\)|\*\*\*([^\n]+?)\*\*\*|\*\*([^\n]+?)\*\*(?!\*)|\*([^*\n]+?)\*|`([^`\n]+)`/gi;
    let at = 0;
    for (const m of text.matchAll(pattern)) {
      parent.appendChild(document.createTextNode(text.slice(at, m.index)));
      const [kind, id] = m[2]?.split("/") ?? [];
      const agent =
        id && agents.find((a) => a.id === groupMentionKey(kind, id));
      if (agent) parent.appendChild(mentionChip(agent));
      else if (m[2]) parent.appendChild(document.createTextNode(m[0]));
      else {
        const e = document.createElement(
          m[3] || m[4] ? "strong" : m[5] ? "em" : "code",
        );
        if (m[3]) {
          const em = document.createElement("em");
          inline(em, m[3]);
          e.append(em);
        } else if (m[6]) e.textContent = m[6];
        else inline(e, m[4] || m[5]);
        parent.appendChild(e);
      }
      at = m.index! + m[0].length;
    }
    parent.appendChild(document.createTextNode(text.slice(at)));
  };
  let list: HTMLUListElement | null = null;
  value.split("\n").forEach((line, index) => {
    if (line.startsWith("- ")) {
      if (!list) {
        list = document.createElement("ul");
        root.append(list);
      }
      const li = document.createElement("li");
      inline(li, line.slice(2));
      list.append(li);
    } else {
      list = null;
      if (index && root.lastChild?.nodeName !== "UL")
        root.append(document.createElement("br"));
      inline(root, line);
    }
  });
}
function mentionChip(agent: Agent) {
  const chip = document.createElement("span");
  chip.contentEditable = "false";
  chip.className = "composer-mention";
  chip.dataset.agentId = agent.id;
  chip.textContent = `@${agent.name}`;
  return chip;
}
export const GroupRichEditor = forwardRef<
  RichEditorHandle,
  {
    value: string;
    completionContext?: CompletionContext;
    inputHistory?: ChatInputHistory;
    onRecall?: (value: string) => void;
    onChange: (value: string) => void;
    onSend: () => void;
    onFiles: (
      files: File[],
      uploaded: (file: Attachment, index: number) => void,
    ) => Promise<void>;
    files: Attachment[];
    workspace: string;
    onRemove: (file: Attachment) => Promise<void>;
    placeholder?: string;
    onMention: (id: string) => void;
    agents: Agent[];
    disabled: boolean;
    mentionsLocked: boolean;
    attachmentsLocked?: boolean;
    onCompositionChange?: (value: boolean) => void;
  }
>(function GroupRichEditor(
  {
    value,
    completionContext,
    inputHistory,
    onChange,
    onRecall = onChange,
    onSend,
    onFiles,
    onMention,
    files,
    workspace,
    onRemove,
    placeholder,
    agents,
    disabled,
    mentionsLocked,
    attachmentsLocked = false,
    onCompositionChange,
  },
  ref,
) {
  const root = useRef<HTMLDivElement>(null),
    saved = useRef<Range | null>(null),
    last = useRef<string | null>(null),
    acknowledged = useRef<string | null>(null);
  const [imageHosts, setImageHosts] = useState<HTMLElement[]>([]);
  const mounted = useRef(true);
  const composing = useRef(false);
  const history = useChatInputHistory(disabled ? undefined : inputHistory);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const refreshImages = () =>
    setImageHosts(
      Array.from(
        root.current?.querySelectorAll<HTMLElement>("[data-image-id]") || [],
      ),
    );
  const [query, setQuery] = useState<string | null>(null),
    [active, setActive] = useState(0);
  const [focused, setFocused] = useState(false),
    [atEnd, setAtEnd] = useState(false),
    [ime, setIme] = useState(false);
  const preference = "acs-chat-completion:" + (completionContext?.scope || "");
  const readPreference = () => {
    try {
      return sessionStorage.getItem(preference) !== "off";
    } catch {
      return true;
    }
  };
  const [completionPreference, setCompletionPreference] = useState(() => ({
    key: preference,
    enabled: readPreference(),
  }));
  const completionEnabled =
    completionPreference.key === preference
      ? completionPreference.enabled
      : readPreference();
  useEffect(() => {
    setCompletionPreference({ key: preference, enabled: readPreference() });
  }, [preference]);
  const completion = useChatCompletion(
    completionContext,
    workspace,
    value,
    completionEnabled &&
      focused &&
      atEnd &&
      !disabled &&
      !ime &&
      query === null,
  );
  const ghostNode = useRef<HTMLElement | null>(null);
  const clearGhost = () => {
    ghostNode.current?.remove();
    ghostNode.current = null;
  };
  const caretAtEnd = () => {
    const node = root.current,
      selection = getSelection();
    if (!node || !selection?.rangeCount || !node.contains(selection.anchorNode))
      return false;
    // Chromium can represent an empty editable as a selected empty text node.
    // It is safe to insert there, but never replace a nonempty selection.
    if (
      !selection.isCollapsed &&
      (node.textContent ||
        node.querySelector("[data-image-id]") ||
        !node.contains(selection.focusNode))
    )
      return false;
    const tail = selection.getRangeAt(0).cloneRange();
    tail.setEnd(node, node.childNodes.length);
    const fragment = tail.cloneContents();
    fragment
      .querySelectorAll("[data-completion-ghost]")
      .forEach((n) => n.remove());
    return !fragment.textContent && !fragment.querySelector("[data-image-id]");
  };
  const updateCaret = () => setAtEnd(caretAtEnd());
  useEffect(() => {
    document.addEventListener("selectionchange", updateCaret);
    return () => document.removeEventListener("selectionchange", updateCaret);
  }, []);
  const matchRange = useRef<Range | null>(null);
  const candidates = agents.filter((a) =>
    a.name.toLocaleLowerCase().includes((query || "").toLocaleLowerCase()),
  );
  // Only a changed parent value can replace the editable DOM. Polls recreate
  // agent props; their passive effects could run after the next native input
  // and overwrite it with the previous value, collapsing the caret to zero.
  // Reconcile synchronously at commit, before another input can be delivered.
  useLayoutEffect(() => {
    if (!root.current || value === acknowledged.current) return;
    acknowledged.current = value;
    if (value === last.current) return;
    const current = Array.from(root.current.childNodes)
      .map(editorMarkdown)
      .join("")
      .replace(/\n$/, "");
    const missing = [...inlineImageIDs(current)].filter(
      (id) => !inlineImageIDs(value).has(id),
    );
    // A completed image deletion changes the parent draft asynchronously. Keep
    // surrounding text nodes (and their live browser selection) intact.
    if (
      missing.length &&
      missing.reduce((text, id) => removeImageReference(text, id), current) ===
        value
    ) {
      root.current
        .querySelectorAll<HTMLElement>("[data-image-id]")
        .forEach((node) => {
          if (missing.includes(node.dataset.imageId!)) node.remove();
        });
      last.current = value;
      refreshImages();
      return;
    }
    loadMarkdown(root.current, value, agents, files);
    refreshImages();
    last.current = value;
    saved.current = null;
  }, [value, agents, files]);
  const remember = () => {
    const selection = window.getSelection();
    if (selection?.rangeCount && root.current?.contains(selection.anchorNode))
      saved.current = selection.getRangeAt(0).cloneRange();
  };
  const restore = () => {
    root.current?.focus();
    const selection = window.getSelection();
    if (
      saved.current &&
      root.current?.contains(saved.current.commonAncestorContainer)
    ) {
      selection?.removeAllRanges();
      selection?.addRange(saved.current);
    }
  };
  const changed = (clearEmpty = false) => {
    if (!root.current) return;
    history.reset();
    clearGhost();
    const hasImage = root.current.querySelector(
      "[data-image-id], [data-pending-image]",
    );
    if (clearEmpty && !root.current.textContent && !hasImage)
      root.current.replaceChildren();
    const next =
      root.current.textContent?.trim() || hasImage
        ? Array.from(root.current.childNodes)
            .map(editorMarkdown)
            .join("")
            .replace(/\n$/, "")
        : "";
    const removed = [...inlineImageIDs(last.current || "")].filter(
      (id) => !inlineImageIDs(next).has(id),
    );
    last.current = next;
    onChange(next);
    for (const id of removed) {
      const file = files.find((f) => f.id === id);
      if (file && !attachmentsLocked) void onRemove(file).catch(() => {});
    }
    refreshImages();
    remember();
    updateCaret();
    const sel = window.getSelection();
    const node = sel?.anchorNode;
    if (
      !mentionsLocked &&
      sel?.isCollapsed &&
      node?.nodeType === Node.TEXT_NODE &&
      root.current.contains(node)
    ) {
      const m = (node.textContent || "")
        .slice(0, sel.anchorOffset)
        .match(/(?:^|\s)@([^@\s]*)$/);
      if (m) {
        const range = document.createRange();
        range.setStart(node, sel.anchorOffset - m[1].length - 1);
        range.setEnd(node, sel.anchorOffset);
        matchRange.current = range;
        setQuery(m[1]);
        setActive(0);
        return;
      }
    }
    matchRange.current = null;
    setQuery(null);
  };
  const insertText = (text: string) => {
    if (disabled) return;
    clearGhost();
    restore();
    document.execCommand("insertText", false, text);
    changed();
  };
  const acceptCompletion = () => {
    const suffix = completion.suffix;
    if (disabled || !suffix || !ghostNode.current || !caretAtEnd())
      return false;
    completion.dismiss();
    remember();
    insertText(suffix);
    return true;
  };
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
    // A soft keyboard can insert punctuation without a usable keydown event.
    const editor = root.current;
    if (!editor) return;
    editor.addEventListener("beforeinput", acceptPunctuation);
    return () => editor.removeEventListener("beforeinput", acceptPunctuation);
  }, []);
  const insertNode = (node: Node) => {
    restore();
    const selection = window.getSelection();
    let range =
      selection?.rangeCount && root.current?.contains(selection.anchorNode)
        ? selection.getRangeAt(0)
        : null;
    if (!range && root.current) {
      range = document.createRange();
      range.selectNodeContents(root.current);
      range.collapse(false);
    }
    if (!range) return;
    range.deleteContents();
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    selection?.removeAllRanges();
    selection?.addRange(range);
    saved.current = range.cloneRange();
  };
  const insertFiles = (selected: File[]) => {
    if (disabled || attachmentsLocked || !selected.length) return;
    const pending = selected.map((file) => {
      if (!file.type.startsWith("image/")) return null;
      const chip = document.createElement("span");
      chip.contentEditable = "false";
      chip.className = "composer-inline-image is-uploading";
      chip.dataset.pendingImage = "true";
      const url = URL.createObjectURL(file),
        img = document.createElement("img");
      img.src = url;
      img.alt = file.name;
      const label = document.createElement("span");
      label.textContent = translate("上传中…");
      chip.append(img, label);
      insertNode(chip);
      return { chip, url };
    });
    remember();
    void onFiles(selected, (file, index) => {
      const item = pending[index];
      if (!item) return;
      if (!mounted.current) return;
      if (!root.current?.contains(item.chip)) {
        void onRemove(file).catch(() => {});
        return;
      }
      const selection = window.getSelection(),
        parent = item.chip.parentNode;
      const justAfter =
        selection?.isCollapsed &&
        selection.anchorNode === parent &&
        selection.anchorOffset ===
          Array.from(parent!.childNodes).indexOf(item.chip) + 1;
      const replacement = imageChip(file);
      item.chip.replaceWith(replacement);
      if (justAfter) {
        const range = document.createRange();
        range.setStartAfter(replacement);
        range.collapse(true);
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      changed();
    }).finally(() => {
      for (const item of pending)
        if (item) {
          item.chip.remove();
          URL.revokeObjectURL(item.url);
        }
      if (mounted.current) changed();
    });
  };
  const choose = (agent: Agent) => {
    if (
      mentionsLocked ||
      disabled ||
      !matchRange.current ||
      !root.current?.contains(matchRange.current.commonAncestorContainer)
    )
      return;
    const range = matchRange.current;
    range.deleteContents();
    const chip = mentionChip(agent),
      space = document.createTextNode(" ");
    range.insertNode(space);
    range.insertNode(chip);
    range.setStartAfter(space);
    range.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    saved.current = range.cloneRange();
    root.current?.focus();
    onMention(agent.id);
    changed();
    setQuery(null);
  };
  useLayoutEffect(() => {
    clearGhost();
    if (!root.current || !completion.suffix || !atEnd || !focused || ime)
      return;
    const ghost = document.createElement("span");
    ghost.dataset.completionGhost = "true";
    ghost.className = "chat-completion-ghost";
    ghost.contentEditable = "false";
    ghost.setAttribute("aria-hidden", "true");
    ghost.textContent = completion.suffix;
    ghostNode.current = ghost;
    if (!value) {
      // An inline non-editable child can turn an empty Chromium caret into a
      // selection. Keep the whole-message prediction outside the editable DOM.
      const style = getComputedStyle(root.current);
      ghost.classList.add("chat-completion-empty");
      ghost.style.top =
        root.current.offsetTop + parseFloat(style.paddingTop) + "px";
      ghost.style.left =
        root.current.offsetLeft + parseFloat(style.paddingLeft) + "px";
      ghost.style.width =
        root.current.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight) +
        "px";
      ghost.style.font = style.font;
      root.current.parentElement?.append(ghost);
    } else root.current.append(ghost);
    return clearGhost;
  }, [completion.suffix, value, atEnd, focused, ime]);
  const copy = (
    event: import("react").ClipboardEvent<HTMLDivElement>,
    cut = false,
  ) => {
    if (!root.current?.querySelector("[data-completion-ghost]")) return;
    const selection = getSelection();
    if (!selection?.rangeCount) return;
    const fragment = selection.getRangeAt(0).cloneContents();
    fragment
      .querySelectorAll("[data-completion-ghost]")
      .forEach((n) => n.remove());
    event.preventDefault();
    event.clipboardData.setData("text/plain", fragment.textContent || "");
    if (cut) {
      clearGhost();
      document.execCommand("delete");
      changed();
    }
  };
  useImperativeHandle(ref, () => ({
    focus: () => root.current?.focus(),
    insertText,
    insertFiles,
    format: (command) => {
      if (!disabled) {
        restore();
        document.execCommand(command);
        changed();
      }
    },
  }));
  return (
    <div className="group-rich-input">
      {query !== null && (
        <div
          className="inline-mention-picker"
          role="listbox"
          aria-label={translate("选择群成员")}
          id="group-mention-options"
        >
          {candidates.length ? (
            candidates.map((a, i) => (
              <button
                type="button"
                id={`group-mention-${i}`}
                role="option"
                aria-selected={i === active}
                key={a.id}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(a)}
              >
                <span>@{a.name}</span>
                <small>
                  {isOrcaMemberKey(a.id) ? "Orca Bot" : translate("本条回应")}
                </small>
              </button>
            ))
          ) : (
            <p>{translate("没有匹配的群成员")}</p>
          )}
        </div>
      )}
      <div
        ref={root}
        className="group-rich-editor"
        role="textbox"
        aria-label={translate("消息内容")}
        aria-multiline="true"
        aria-disabled={disabled}
        aria-autocomplete={query !== null ? "list" : "inline"}
        aria-controls={query !== null ? "group-mention-options" : undefined}
        aria-activedescendant={
          query !== null && candidates.length
            ? `group-mention-${active}`
            : undefined
        }
        data-placeholder={
          placeholder || translate("发送消息，输入 @ 选择成员…")
        }
        contentEditable={!disabled}
        suppressContentEditableWarning
        onFocus={() => {
          setFocused(true);
          updateCaret();
          // Returning from account/language dialogs should resume the saved
          // insertion point. A mouse click can still place a new caret after focus.
          if (
            saved.current &&
            root.current?.contains(saved.current.startContainer)
          )
            restore();
        }}
        onCompositionStart={() => {
          clearGhost();
          setIme(true);
          composing.current = true;
          onCompositionChange?.(true);
        }}
        onCompositionEnd={() => {
          setIme(false);
          changed();
          composing.current = false;
          onCompositionChange?.(false);
        }}
        onInput={() => changed(true)}
        onKeyUp={remember}
        onMouseUp={() => {
          remember();
          updateCaret();
        }}
        onMouseDown={() => {
          if (completion.suffix) {
            clearGhost();
            completion.dismiss();
          }
        }}
        onCopy={(e) => copy(e)}
        onCut={(e) => copy(e, true)}
        onBlur={() => {
          history.reset();
          clearGhost();
          setFocused(false);
          setIme(false);
          if (composing.current) {
            changed();
            composing.current = false;
            onCompositionChange?.(false);
          }
          remember();
          setQuery(null);
        }}
        onKeyDown={(e) => {
          if (
            e.nativeEvent.isComposing ||
            composing.current ||
            e.keyCode === 229
          )
            return;
          if (query !== null) {
            if (["ArrowDown", "ArrowUp"].includes(e.key)) {
              e.preventDefault();
              setActive((i) =>
                candidates.length
                  ? (i + (e.key === "ArrowDown" ? 1 : candidates.length - 1)) %
                    candidates.length
                  : 0,
              );
              return;
            }
            if ((e.key === "Enter" || e.key === "Tab") && candidates.length) {
              e.preventDefault();
              choose(candidates[active] || candidates[0]);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              setQuery(null);
              return;
            }
          }
          if (inputHistory && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
            const editor = e.currentTarget;
            const selection = getSelection();
            if (
              selection?.rangeCount &&
              editor.contains(selection.anchorNode) &&
              editor.contains(selection.focusNode)
            ) {
              const start = selection.getRangeAt(0).cloneRange();
              const collapsed = start.collapsed;
              start.setStart(editor, 0);
              if (
                (!value && !editor.textContent) ||
                (collapsed &&
                  !start.toString() &&
                  !start
                    .cloneContents()
                    .querySelector("br, [data-image-id], [data-pending-image]"))
              ) {
                const recalled = history.move(e, value);
                if (recalled !== undefined) {
                  clearGhost();
                  completion.dismiss();
                  loadMarkdown(editor, recalled, agents, files);
                  last.current = recalled;
                  refreshImages();
                  start.selectNodeContents(editor);
                  start.collapse(true);
                  selection.removeAllRanges();
                  selection.addRange(start);
                  remember();
                  updateCaret();
                  onRecall(recalled);
                  return;
                }
              }
            }
          }
          if (
            e.key === "Tab" &&
            !e.shiftKey &&
            !e.altKey &&
            !e.ctrlKey &&
            !e.metaKey &&
            acceptCompletion()
          ) {
            e.preventDefault();
            return;
          }
          if (
            !["Shift", "Control", "Meta", "Alt", "！", "Unidentified"].includes(
              e.key,
            )
          ) {
            clearGhost();
            completion.dismiss();
          }
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            history.reset();
            onSend();
          }
        }}
        onPaste={(e) => {
          e.preventDefault();
          const text = e.clipboardData.getData("text/plain");
          if (text) insertText(text);
          if (e.clipboardData.files.length)
            insertFiles(Array.from(e.clipboardData.files));
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const range = document.caretRangeFromPoint(e.clientX, e.clientY);
          if (range && root.current?.contains(range.startContainer)) {
            saved.current = range;
          } else remember();
          if (e.dataTransfer.files.length)
            insertFiles(Array.from(e.dataTransfer.files));
        }}
        onDragOver={(e) => e.preventDefault()}
      />
      {completionContext && (
        <div className="chat-completion-controls">
          <button
            type="button"
            aria-pressed={completionEnabled}
            onClick={() => {
              const enabled = !completionEnabled;
              setCompletionPreference({ key: preference, enabled });
              clearGhost();
              completion.dismiss();
              try {
                sessionStorage.setItem(preference, enabled ? "on" : "off");
              } catch {}
            }}
          >
            {translate("AI 自动补全")}
          </button>
          <span role="status">
            {completion.status === "loading"
              ? translate("正在预测…")
              : completion.status === "unavailable"
                ? translate("补全暂不可用，可继续输入")
                : completion.suffix
                  ? translate("Tab 或「！」接受 · Esc 取消")
                  : completionEnabled
                    ? translate("根据当前会话预测，Tab 或「！」接受")
                    : ""}
          </span>
        </div>
      )}
      {imageHosts.map((host) => {
        const file = files.find((f) => f.id === host.dataset.imageId);
        return file
          ? createPortal(
              <ComposerImage
                file={file}
                workspace={workspace}
                locked={attachmentsLocked}
                remove={() => {
                  if (!attachmentsLocked) void onRemove(file).catch(() => {});
                }}
              />,
              host,
              file.id,
            )
          : null;
      })}
    </div>
  );
});
