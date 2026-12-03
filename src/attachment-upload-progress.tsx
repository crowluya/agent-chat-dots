import { useEffect, useRef, useState } from "react";
import { t as translate } from "./i18n";
import {
  uploadAttachmentBatch,
  type UploadProgress,
} from "./attachment-upload";
import type { Attachment } from "./api";

export function useAttachmentUploads(scope: string, workspace: string) {
  const controller = useRef<AbortController | null>(null);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const [rows, setRows] = useState<UploadProgress[]>([]);
  const [running, setRunning] = useState(false);
  useEffect(() => {
    setRows([]);
    setRunning(false);
    return () =>
      controller.current?.abort(new DOMException("Navigation", "AbortError"));
  }, [scope]);
  return {
    rows,
    running,
    cancel: () =>
      controller.current?.abort(new DOMException("Cancelled", "AbortError")),
    async start(
      files: File[],
      session: string,
      uploaded: (file: Attachment, index: number) => void,
    ) {
      if (controller.current && !controller.current.signal.aborted)
        throw Error(translate("请等待当前上传完成"));
      const active = new AbortController();
      controller.current = active;
      setRows([]);
      setRunning(true);
      try {
        await uploadAttachmentBatch(files, {
          session,
          workspace,
          signal: active.signal,
          changed: (index, row) => {
            if (currentScope.current !== scope) return;
            setRows((old) => {
              const next = [...old];
              next[index] = row;
              return next;
            });
          },
          uploaded: (file, index) => {
            if (currentScope.current === scope) uploaded(file, index);
          },
        });
      } finally {
        if (controller.current === active) {
          controller.current = null;
          if (currentScope.current === scope) setRunning(false);
        }
      }
    },
  };
}

export function AttachmentUploadProgress({
  upload,
}: {
  upload: ReturnType<typeof useAttachmentUploads>;
}) {
  if (!upload.rows.length) return null;
  const labels = {
    queued: "等待上传",
    uploading: "上传中…",
    processing: "处理中…",
    complete: "上传完成",
    failed: "上传失败",
    cancelled: "已取消",
  };
  return (
    <div className="attachment-upload-progress" aria-live="polite">
      {upload.rows.map((row, index) => (
        <div key={index} className="upload-progress-row">
          <span title={row.name}>{row.name}</span>
          <progress
            max={row.total || 1}
            value={row.loaded}
            aria-label={row.name}
          />
          <small>
            {translate(labels[row.state])}{" "}
            {row.state === "uploading" && row.total > 0
              ? `${Math.floor((row.loaded / row.total) * 100)}%`
              : ""}
          </small>
        </div>
      ))}
      {upload.running && (
        <button type="button" onClick={upload.cancel}>
          {translate("取消上传")}
        </button>
      )}
    </div>
  );
}
