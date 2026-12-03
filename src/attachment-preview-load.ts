import type { Attachment } from "./api.ts";
import { t as translate } from "./i18n.ts";

export const AUTO_PREVIEW_BYTES = 2 * 1024 * 1024;
export const MANUAL_PREVIEW_BYTES = 32 * 1024 * 1024;
export type PreviewProgress = { loaded: number; total?: number };
export class PreviewLoadError extends Error {
  status: number;
  needsConsent: boolean;
  constructor(message: string, status = 0, needsConsent = false) {
    super(message);
    this.status = status;
    this.needsConsent = needsConsent;
  }
}
const consentRequired = () =>
  new PreviewLoadError(translate("文件较大，请点击加载预览。"), 413, true);
const tooLarge = () =>
  new PreviewLoadError(
    translate("文件超过 32 MiB 预览上限，请下载原文件。"),
    413,
  );

// Read the original authorized download for explicitly requested large text.
// HTML remains data: its caller renders it only in the existing opaque sandbox.
export async function fetchPreviewBlob(
  file: Attachment,
  workspace: string,
  {
    image = false,
    thumbnail = false,
    allowLarge = false,
    signal,
    generation,
    assertCurrent = () => {},
    onProgress,
    onUnauthorized,
    fetcher = fetch,
  }: {
    image?: boolean;
    thumbnail?: boolean;
    allowLarge?: boolean;
    signal: AbortSignal;
    generation?: string;
    assertCurrent?: () => void;
    onProgress?: (progress: PreviewProgress) => void;
    onUnauthorized?: () => void;
    fetcher?: typeof fetch;
  },
) {
  signal.throwIfAborted();
  assertCurrent();
  if (!image && file.size_bytes > MANUAL_PREVIEW_BYTES) throw tooLarge();
  if (!image && !allowLarge && file.size_bytes > AUTO_PREVIEW_BYTES)
    throw consentRequired();
  const response = await fetcher(
    thumbnail
      ? `/app/attachments/${file.id}/thumbnail`
      : `/api/attachments/${file.id}/${image || allowLarge ? "download" : "content"}`,
    {
      credentials: "same-origin",
      signal,
      headers: {
        "X-Workspace-ID": workspace,
        ...(generation ? { "X-App-Session": generation } : {}),
      },
    },
  );
  try {
    signal.throwIfAborted();
    assertCurrent();
  } catch (error) {
    await response.body?.cancel().catch(() => {});
    throw error;
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401) onUnauthorized?.();
    if (response.status === 413 && !image && !allowLarge)
      throw consentRequired();
    throw new PreviewLoadError(
      translate(
        [401, 403, 404, 410].includes(response.status)
          ? "附件不存在或无权访问，请重新打开会话。"
          : response.status === 415
            ? "此类型不支持预览，请下载原文件。"
            : "文件加载失败，请重试。",
      ),
      response.status,
    );
  }
  if (image) {
    const blob = await response.blob();
    signal.throwIfAborted();
    assertCurrent();
    return blob;
  }
  const limit = allowLarge ? MANUAL_PREVIEW_BYTES : AUTO_PREVIEW_BYTES;
  const length = response.headers.get("content-encoding")
    ? 0
    : Number(response.headers.get("content-length"));
  const declared =
    Number.isSafeInteger(length) && length > 0 ? length : undefined;
  if (declared && declared > limit) {
    await response.body?.cancel();
    throw allowLarge ? tooLarge() : consentRequired();
  }
  const total = declared || (file.size_bytes > 0 ? file.size_bytes : undefined);
  onProgress?.({ loaded: 0, total });
  const reader = response.body?.getReader();
  if (!reader) throw new PreviewLoadError(translate("文件加载失败，请重试。"));
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0,
    lastReported = 0,
    completed = false;
  const abort = () => {
    void reader.cancel(signal.reason).catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      assertCurrent();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      assertCurrent();
      if (done) break;
      loaded += value.byteLength;
      if (loaded > limit) throw allowLarge ? tooLarge() : consentRequired();
      chunks.push(value);
      if (performance.now() - lastReported >= 50) {
        lastReported = performance.now();
        onProgress?.({
          loaded,
          total: total && loaded <= total ? total : undefined,
        });
      }
    }
    if (declared && loaded !== declared)
      throw new PreviewLoadError(translate("文件传输未完成，请重试。"));
    completed = true;
    onProgress?.({ loaded, total: loaded });
    return new Blob(chunks, {
      type: response.headers.get("content-type") || file.content_type,
    });
  } finally {
    signal.removeEventListener("abort", abort);
    if (!completed) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
