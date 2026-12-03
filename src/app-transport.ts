import { reportUnauthorized } from "./auth-loss.ts";
import type { Identity } from "../contracts/management/index.ts";
import { networkRequests } from "./request-scheduler.ts";
import { sameSession, sessionEpoch } from "./browser-session.ts";
import { ManagementError } from "./management-error.ts";
export async function applicationRequest<T>(
  path: string,
  identity?: Identity,
  scopeId?: string,
  data?: unknown,
  method = "GET",
  signal?: AbortSignal,
): Promise<T> {
  const epoch = sessionEpoch();
  const mutation = method !== "GET";
  const assertCurrent = () => {
    if (epoch !== sessionEpoch() || (identity && !sameSession(identity)))
      throw new ManagementError(
        "会话已切换，请重新打开页面。",
        "STALE_SESSION",
        mutation ? "unknown" : "not_submitted",
        409,
      );
  };
  const perform = async () => {
    assertCurrent();
    let response: Response;
    try {
      response = await fetch(path, {
        method,
        credentials: "same-origin",
        signal: signal || AbortSignal.timeout(65000),
        headers: {
          ...(identity ? { "X-Management-Session": identity.generation } : {}),
          ...(scopeId ? { "X-Workspace-ID": scopeId } : {}),
          ...(mutation
            ? { "X-Agent-Chat": "1", "Content-Type": "application/json" }
            : {}),
        },
        ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
      });
    } catch (error) {
      assertCurrent();
      if (!mutation && signal?.aborted) throw error;
      throw new ManagementError(
        mutation
          ? "响应中断，操作结果未知。请刷新核对，避免重复提交。"
          : "读取失败，请刷新重试。",
        "TRANSPORT_ERROR",
        mutation ? "unknown" : "not_submitted",
      );
    }
    assertCurrent();
    let value;
    try {
      value = await response.json();
    } catch {
      assertCurrent();
      throw new ManagementError(
        mutation
          ? "响应无法解析，操作可能已完成。请刷新核对。"
          : "响应无法解析，请刷新重试。",
        "INVALID_RESPONSE",
        mutation ? "unknown" : "not_submitted",
        response.status,
      );
    }
    assertCurrent();
    if (!response.ok) {
      if (response.status === 401 && identity && sameSession(identity))
        void reportUnauthorized();
      throw new ManagementError(
        value?.error || "管理操作失败",
        value?.code || "REQUEST_FAILED",
        ["unknown", "not_submitted"].includes(value?.outcome)
          ? value?.outcome
          : mutation && response.status >= 500
            ? "unknown"
            : "not_submitted",
        response.status,
      );
    }
    if (
      mutation &&
      (value?.outcome !== "committed" ||
        !value.value ||
        !["not_requested", "unverified"].includes(value.execution))
    )
      throw new ManagementError(
        "后端未确认结果。请刷新记录核对，避免重复提交。",
        "INVALID_RESPONSE",
        "unknown",
        response.status,
      );
    return value as T;
  };
  return mutation ? perform() : networkRequests.run(perform, { signal });
}
