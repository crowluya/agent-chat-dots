import type { ChatMessage, PendingTask, TaskLog } from "./api";
import { issueReferences } from "./chat-model.ts";
import {
  orderedLogs,
  toolActivity,
  type ActivityRun,
} from "./tool-activity.ts";

export type ReplySegment =
  | { kind: "text"; key: string; content: string; at?: string }
  | { kind: "error"; key: string; content: string; at?: string }
  | { kind: "tools"; key: string; rows: TaskLog[]; at?: string };

// The native stream flushes text into adjacent fragments. Concatenate them;
// tool calls separate feedback blocks and keep their own stable fold keys.
export function replySegments(rows: TaskLog[], savedText = ""): ReplySegment[] {
  const segments: ReplySegment[] = [];
  const waiting: {
    id?: string;
    tool?: string;
    segment: Extract<ReplySegment, { kind: "tools" }>;
    settled: boolean;
  }[] = [];
  for (const log of orderedLogs(rows)) {
    const previous = segments.at(-1);
    if (log.type === "text" && log.content) {
      if (previous?.kind === "text") previous.content += log.content;
      else
        segments.push({
          kind: "text",
          key: `text:${log.seq}`,
          content: log.content,
          at: log.created_at,
        });
    } else if (
      ["tool_use", "tool_result", "log", "status", "operation"].includes(
        log.type,
      )
    ) {
      const owner =
        log.type === "tool_result"
          ? waiting.find(
              (call) =>
                !call.settled &&
                (log.call_id
                  ? call.id === log.call_id
                  : call.tool === log.tool),
            )
          : undefined;
      if (owner) {
        owner.segment.rows.push(log);
        owner.settled = true;
      } else {
        const segment: Extract<ReplySegment, { kind: "tools" }> =
          previous?.kind === "tools"
            ? previous
            : {
                kind: "tools",
                key: `tools:${log.seq}`,
                rows: [],
                at: log.created_at,
              };
        if (previous !== segment) segments.push(segment);
        segment.rows.push(log);
        if (log.type === "tool_use")
          waiting.push({
            id: log.call_id,
            tool: log.tool,
            segment,
            settled: false,
          });
      }
    } else if (log.type === "error" && log.content) {
      // A tool failure is part of its fold. A reply failure without tools stays
      // readable, without introducing a generic task/run panel.
      if (previous?.kind === "tools") previous.rows.push(log);
      else
        segments.push({
          kind: "error",
          key: `error:${log.seq}`,
          content: log.content,
          at: log.created_at,
        });
    }
  }
  if (savedText.trim()) {
    const texts = segments.filter((s) => s.kind === "text");
    const normalize = (s: string) => s.replace(/\s+/g, " ").trim();
    const saved = normalize(savedText);
    const combined = normalize(texts.map((t) => t.content).join(""));
    const last = texts.at(-1);
    // The persisted answer identifies a real final-message boundary even when
    // the native stream coalesced it with the preceding feedback fragment.
    const rawFinal = savedText.trim();
    if (last && last.content.trimEnd().endsWith(rawFinal)) {
      const prefix = last.content
        .trimEnd()
        .slice(0, -rawFinal.length)
        .trimEnd();
      if (prefix) last.content = prefix + "\n\n" + rawFinal;
    }
    const covered =
      saved === combined ||
      saved === normalize(texts.map((t) => t.content).join("\n\n")) ||
      texts.some((t) => normalize(t.content).endsWith(saved));
    if (!covered) {
      // Persisted text is authoritative when the final stream fragments were
      // missed during reconnect. Replace a prefix rather than echoing it twice.
      if (last && saved.startsWith(normalize(last.content)))
        last.content = savedText;
      else {
        let overlap = 0;
        if (last)
          for (
            let n = Math.min(last.content.length, savedText.length);
            n >= 8;
            n--
          ) {
            if (last.content.endsWith(savedText.slice(0, n))) {
              overlap = n;
              break;
            }
          }
        if (last && overlap) {
          const prefix = last.content.slice(0, -overlap).trimEnd();
          last.content = (prefix ? prefix + "\n\n" : "") + savedText;
        } else
          segments.push({
            kind: "text",
            key: "text:saved",
            content: savedText,
          });
      }
    }
  }
  return segments;
}
// Read only visible assistant prose, never commands or raw tool output. Joining
// the reconciled reply handles streamed fragments and saved-history fallback.
export function replyIssueReferences(
  rows: TaskLog[],
  savedText = "",
  streaming = false,
  limit = 3,
): string[] {
  const text = replySegments(rows, savedText)
    .filter((segment) => segment.kind === "text")
    .map((segment) => segment.content)
    .join("\n\n");
  // A live stream ending in SID-7 may still be writing SID-774. Wait for a
  // delimiter or a settled reply before issuing a read for that trailing key.
  return issueReferences(
    streaming && !savedText.trim()
      ? text.replace(/\b[A-Z][A-Z0-9]{1,12}-\d*$/, "")
      : text,
    limit,
  );
}
export function toolSegmentRun(
  segment: Extract<ReplySegment, { kind: "tools" }>,
  next: ReplySegment | undefined,
  replying: boolean,
  run?: ActivityRun,
  settledAt?: string,
  lastTools = !next,
): ActivityRun {
  const unfinished =
    toolActivity(segment.rows).steps >
    segment.rows.filter((l) => l.type === "tool_result").length;
  const failed = segment.rows.some((l) => l.type === "error");
  const active = replying && (!next || unfinished) && !failed;
  const ends = [
    next?.at,
    segment.rows.at(-1)?.created_at,
    ...(!next ? [run?.completed_at, settledAt] : []),
  ].filter((at): at is string => !!at && Number.isFinite(Date.parse(at)));
  const end = ends.sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);
  return {
    status:
      lastTools && run?.status === "cancelled"
        ? "cancelled"
        : failed
          ? "failed"
          : active
            ? run?.status || "running"
            : !next && run?.status === "failed"
              ? "failed"
              : "completed",
    started_at: segment.at || run?.started_at,
    completed_at: active && run?.status !== "cancelled" ? undefined : end,
  };
}
export type ConversationRow =
  | { kind: "user"; key: string; message: ChatMessage }
  | {
      kind: "assistant";
      key: string;
      task?: string;
      session: string;
      messages: ChatMessage[];
      pending?: PendingTask;
    };
export function conversationRows(
  messages: ChatMessage[],
  pending: [string, PendingTask][],
): ConversationRow[] {
  const rows: ConversationRow[] = [];
  const replies = new Map<
    string,
    Extract<ConversationRow, { kind: "assistant" }>
  >();
  for (const message of messages) {
    if (message.role === "user") {
      rows.push({ kind: "user", key: `message:${message.id}`, message });
      continue;
    }
    const key = `reply:${message.task_id || message.id}`;
    const existing = replies.get(key);
    if (existing) existing.messages.push(message);
    else {
      const row: Extract<ConversationRow, { kind: "assistant" }> = {
        kind: "assistant",
        key,
        task: message.task_id,
        session: message.chat_session_id,
        messages: [message],
      };
      replies.set(key, row);
      rows.push(row);
    }
  }
  for (const [session, head] of pending) {
    if (!head.task_id) continue;
    const key = `reply:${head.task_id}`;
    const existing = replies.get(key);
    if (existing) existing.pending = head;
    else {
      const row: Extract<ConversationRow, { kind: "assistant" }> = {
        kind: "assistant",
        key,
        task: head.task_id,
        session,
        messages: [],
        pending: head,
      };
      replies.set(key, row);
      rows.push(row);
    }
  }
  return rows;
}
