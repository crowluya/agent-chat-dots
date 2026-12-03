import { reportUnauthorized } from "./auth-loss.ts";
import {
  beginSessionChange,
  sessionEpoch,
  sessionIdentity,
  installSession,
} from "./browser-session.ts";
import { networkRequests, type RequestPriority } from "./request-scheduler.ts";
import { translateError } from "./i18n.ts";
import { localizedRecord } from "./i18n.ts";
import { getLocale } from "./i18n.ts";
import { t as translate } from "./i18n.ts";
import type { GroupResources, ResourceBinding } from "./group-resources-model";
export interface User {
  id: string;
  name: string;
  email: string;
  avatar_url?: string | null;
}
export interface Workspace {
  id: string;
  name: string;
  slug: string;
}
export interface Agent {
  id: string;
  name: string;
  description: string;
  instructions?: string;
  status: string;
  runtime_id: string;
  runtime_bound?: boolean;
  model: string;
  owner_id?: string;
  avatar_url?: string | null;
  archived_at?: string;
  permission_mode?: string;
  skills?: { id: string; name: string }[];
  max_concurrent_tasks?: number;
  visibility?: string;
}
export interface Runtime {
  owner_id?: string;
  id: string;
  name: string;
  custom_name?: string;
  provider: string;
  status: string;
  device_info: string;
  last_seen_at?: string;
  runtime_mode?: string;
  daemon_id?: string | null;
}
export interface Project {
  id: string;
  title: string;
  description?: string;
  status: string;
  priority?: string;
  issue_count: number;
  done_count: number;
  resource_count?: number;
  updated_at: string;
}
export interface Resource {
  id: string;
  name?: string;
  title?: string;
  type?: string;
  resource_type?: string;
  config?: Record<string, unknown>;
}
export interface Attachment {
  id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  chat_message_id?: string | null;
}
export interface QuickAction {
  id?: string;
  label: string;
  prompt: string;
}
export interface ChatMessage {
  id: string;
  chat_session_id: string;
  role: "user" | "assistant";
  content: string;
  task_id?: string;
  created_at: string;
  attachments?: Attachment[];
  failure_reason?: string;
  message_kind?: string;
  quick_actions?: QuickAction[];
  elapsed_ms?: number;
}
export interface Cursor {
  created_at: string;
  id: string;
}
export interface MessagePage {
  messages: ChatMessage[];
  has_more: boolean;
  limit: number;
  next_cursor?: Cursor;
}
export interface ChatSession {
  id: string;
  workspace_id: string;
  agent_id: string;
  creator_id: string;
  project_id: string | null;
  title: string;
  status: string;
  pinned: boolean;
  created_at: string;
  updated_at: string;
  has_unread: boolean;
  unread_count: number;
  last_message?: {
    content: string;
    role: string;
    created_at: string;
    failure_reason?: string;
  };
}
export interface Group {
  work_states?: string[];
  record_backend?: "issue" | "legacy";
  issue_id?: string;
  issue_identifier?: string;
  issue_state?: string;
  issue_error?: string;
  last_message?: { content: string; created_at: string };
  unread_count?: number;
  id: string;
  title: string;
  description?: string;
  status?: "active" | "archived";
  pinned?: boolean;
  revision?: number;
  share_history?: boolean;
  agent_ids: string[];
  project_ids: string[];
  captain_id: string;
  squad_ids?: string[];
  project_squads?: Record<string, string[]>;
  automations?: {
    id: string;
    title?: string;
    enabled: boolean;
    since: string;
  }[];
  resources?: GroupResources;
  resource_binding?: ResourceBinding | null;
  lanes: Record<string, string>;
  created_at: string;
  updated_at: string;
}
export interface PendingTask {
  task_id?: string;
  status?: string;
  created_at?: string;
  supports_queue: boolean;
  queued_tasks?: {
    task_id: string;
    message_id: string;
    content: string;
    status: string;
    created_at: string;
  }[];
}
export interface TaskLog {
  call_id?: string;
  task_id: string;
  seq: number;
  type: string;
  content?: string;
  tool?: string;
  input?: Record<string, unknown>;
  output?: string;
  output_truncated?: boolean;
  created_at?: string;
}
export interface DraftRestore {
  id: string;
  task_id: string;
  chat_session_id: string;
  content: string;
  attachments?: Attachment[];
  created_at: string;
}
export interface NativeEvent {
  type: string;
  payload?: Record<string, unknown>;
  actor_id?: string;
}
export interface Issue {
  id: string;
  identifier?: string;
  title: string;
  description?: string;
  status: string;
  priority: string;
  assignee_type?: string;
  assignee_id?: string;
  project_id?: string;
  updated_at: string;
  created_at: string;
}

export class ApiError extends Error {
  status: number;
  uncertain: boolean;
  constructor(message: string, status = 0, uncertain = false) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.uncertain = uncertain;
  }
}
const friendlyErrors: Record<string, string> = {
  "chat session is archived": "会话已归档，请先取消归档。",
  "chat agent has no runtime": "此智能体尚未绑定运行时，请先为它配置运行时。",
  "you do not have access to this agent": "你没有调用此智能体的权限。",
  "content is required": "请输入消息内容。",
  "suggestions are not available on this deployment":
    "当前服务暂不提供快捷建议。",
  "there is no active reply to replace": "当前没有正在回复的任务，请刷新队列。",
  "task is no longer queued": "这条消息已开始执行，请刷新队列。",
};
export async function api<T>(
  endpoint: string,
  workspace?: string,
  init: RequestInit & {
    requestPriority?: RequestPriority;
    onRequestQueued?: (promote: () => void) => void;
  } = {},
): Promise<T> {
  if (
    /^\/app\/login\/(pat|verify-code)$/.test(endpoint) ||
    (endpoint === "/app/session" && init.method === "DELETE")
  )
    beginSessionChange();
  const epoch = sessionEpoch();
  const { requestPriority, onRequestQueued, ...request } = init;
  const signal = request.signal || AbortSignal.timeout(65000);
  const background =
    /^\/api\/(tasks\/[^/]+\/messages|agents\/[^/]+\/tasks)(?:[?]|$)/.test(
      endpoint,
    );
  // User mutations start immediately with the current session cookie. Never
  // leave a send/login/delete queued across an account switch.
  if (!["GET", "HEAD"].includes(request.method || "GET"))
    return performRequest<T>(
      endpoint,
      workspace,
      { ...request, signal },
      epoch,
    );
  try {
    return await networkRequests.run(
      () =>
        performRequest<T>(endpoint, workspace, { ...request, signal }, epoch),
      {
        signal,
        priority: requestPriority || (background ? "background" : "foreground"),
        onQueued: onRequestQueued,
      },
    );
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      const mutating = !["GET", "HEAD"].includes(request.method || "GET");
      throw new ApiError(
        translate(
          mutating
            ? "连接中断，操作结果暂不确定。请先刷新记录核对，避免重复提交。"
            : "读取响应超时，请检查网络后重试。",
        ),
        0,
        mutating,
      );
    }
    throw error;
  }
}
async function performRequest<T>(
  endpoint: string,
  workspace: string | undefined,
  init: RequestInit,
  epoch: number,
): Promise<T> {
  const assertCurrent = () => {
    if (epoch !== sessionEpoch())
      throw new ApiError("会话已切换，请重新打开页面。", 409);
  };
  assertCurrent();
  let response: Response;
  const method = init.method || "GET";
  const mutating = !["GET", "HEAD"].includes(method);
  const signal = init.signal || AbortSignal.timeout(65000);
  // Navigation cancellation must stay silent; a deadline is a recoverable
  // transport failure, even when the caller supplied the timeout signal.
  const cancelled = () =>
    init.signal?.aborted && init.signal.reason?.name !== "TimeoutError";
  const transportError = () =>
    new ApiError(
      mutating
        ? translate(
            "响应传输中断，操作结果暂不确定。请先刷新记录核对，避免重复提交。",
          )
        : signal.aborted
          ? translate("读取响应超时，请检查网络后重试。")
          : translate("响应传输中断，请检查网络后重试。"),
      0,
      mutating,
    );
  try {
    response = await fetch(endpoint, {
      ...init,
      credentials: "same-origin",
      signal,
      headers: {
        ...(workspace ? { "X-Workspace-ID": workspace } : {}),
        ...(sessionIdentity()
          ? { "X-App-Session": sessionIdentity()!.generation }
          : {}),
        ...(mutating ? { "X-Agent-Chat": "1" } : {}),
        ...(init.body && !(init.body instanceof FormData)
          ? { "Content-Type": "application/json" }
          : {}),
        ...init.headers,
      },
    });
  } catch (error) {
    assertCurrent();
    if (cancelled()) throw error;
    throw new ApiError(
      mutating
        ? translate(
            "连接中断，操作结果暂不确定。请先刷新记录核对，避免重复提交。",
          )
        : signal.aborted
          ? translate("读取响应超时，请检查网络后重试。")
          : translate("连接失败，请检查网络后重试。"),
      0,
      mutating,
    );
  }
  assertCurrent();
  if (!response.ok) {
    const data = await response.json().catch(() => ({
      error: translate("请求失败（{0}）", [response.status]),
    }));
    assertCurrent();
    if (response.status === 401 && !endpoint.startsWith("/app/login"))
      void reportUnauthorized(endpoint === "/app/session");
    const raw =
      data.error ||
      data.message ||
      translate("请求失败（{0}）", [response.status]);
    throw new ApiError(
      translateError(friendlyErrors[raw] || raw),
      response.status,
      mutating &&
        (data.outcome === "uncertain" ||
          (data.outcome !== "not_submitted" && response.status >= 500)),
    );
  }
  if (response.status === 204) return undefined as T;
  try {
    const value = await response.json();
    assertCurrent();
    if (
      value?.identity &&
      (endpoint === "/app/session" ||
        /^\/app\/login\/(pat|verify-code)$/.test(endpoint))
    )
      installSession(value.identity);
    return value as T;
  } catch (error) {
    assertCurrent();
    if (cancelled()) throw error;
    if (!(error instanceof SyntaxError) || signal.aborted)
      throw transportError();
    throw new ApiError(
      mutating
        ? translate("服务响应无法解析，操作可能已完成。请先刷新记录核对。")
        : translate("服务响应无法解析，请刷新重试。"),
      response.status,
      mutating,
    );
  }
}
export const jsonBody = (body: unknown, method = "POST"): RequestInit => ({
  method,
  body: JSON.stringify(body),
});
export function mergeMessages(...sets: ChatMessage[][]) {
  const byID = new Map<string, ChatMessage>();
  for (const list of sets)
    for (const message of list)
      byID.set(message.id, { ...byID.get(message.id), ...message });
  // Native timestamps have second precision. Stable sorting preserves the
  // server's conversation order when unrelated UUIDs share that timestamp.
  return [...byID.values()].sort((a, b) =>
    a.created_at.localeCompare(b.created_at),
  );
}
export function errorText(error: unknown) {
  return error instanceof Error
    ? translateError(error.message)
    : translate("操作失败，请重试。");
}
export function bytes(size: number) {
  return size >= 1048576
    ? `${(size / 1048576).toFixed(1)} MB`
    : size >= 1024
      ? `${(size / 1024).toFixed(1)} KB`
      : `${size} B`;
}
export function dateLabel(value?: string, detail = false) {
  if (!value) return "";
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return "";
  const today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString(
    getLocale(),
    detail
      ? { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }
      : today
        ? { hour: "2-digit", minute: "2-digit" }
        : { month: "numeric", day: "numeric" },
  );
}
export const statusText: Record<string, string> = localizedRecord({
  idle: "空闲",
  working: "工作中",
  online: "在线",
  offline: "离线",
  blocked: "受阻",
  error: "异常",
  queued: "排队中",
  dispatched: "准备中",
  running: "执行中",
  cancelled: "已取消",
  completed: "已完成",
  failed: "失败",
  deferred: "等待结算",
  waiting_local_directory: "等待工作目录",
  active: "进行中",
  planned: "计划中",
  paused: "已暂停",
  backlog: "待规划",
  todo: "待办",
  in_progress: "进行中",
  in_review: "待审核",
  done: "已完成",
});

export async function downloadAttachment(
  attachment: Attachment,
  workspace: string,
) {
  const epoch = sessionEpoch(),
    identity = sessionIdentity();
  const response = await fetch(`/api/attachments/${attachment.id}/download`, {
    headers: {
      "X-Workspace-ID": workspace,
      ...(identity ? { "X-App-Session": identity.generation } : {}),
    },
    credentials: "same-origin",
  });
  if (epoch !== sessionEpoch())
    throw new ApiError("会话已切换，请重新下载附件。", 409);
  if (!response.ok)
    throw new ApiError(
      translate("附件下载失败，请重新打开文件。"),
      response.status,
    );
  const blob = await response.blob();
  if (epoch !== sessionEpoch())
    throw new ApiError("会话已切换，请重新下载附件。", 409);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = attachment.filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function activityOrder(value: string) {
  const match = value.match(
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/,
  );
  return match ? `${match[1]}.${(match[2] || "").padEnd(9, "0")}Z` : value;
}

export async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      /* Fall back on browsers without clipboard permission. */
    }
  }
  const active = document.activeElement as HTMLElement | null;
  const input = document.createElement("textarea");
  input.value = text;
  input.setAttribute("readonly", "");
  input.style.cssText = "position:fixed;left:-9999px;top:0;";
  document.body.append(input);
  input.select();
  try {
    if (!document.execCommand("copy"))
      throw new Error(translate("复制失败，请手动选择文本。"));
  } finally {
    input.remove();
    active?.focus({ preventScroll: true });
  }
}
