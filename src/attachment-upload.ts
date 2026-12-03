import { reportUnauthorized } from "./auth-loss.ts";
import { sessionIdentity, sessionEpoch } from "./browser-session.ts";
import { ApiError, type Attachment } from "./api.ts";
import { networkRequests } from "./request-scheduler.ts";

export type UploadProgress = {
  name: string;
  loaded: number;
  total: number;
  state:
    "queued" | "uploading" | "processing" | "complete" | "failed" | "cancelled";
};
export type FileUpload = (
  file: File,
  session: string,
  workspace: string,
  signal: AbortSignal,
  progress: (loaded: number, total: number) => void,
) => Promise<Attachment>;

export const uploadFile: FileUpload = (
  file,
  session,
  workspace,
  signal,
  progress,
) => {
  const identity = sessionIdentity();
  const epoch = sessionEpoch();
  return networkRequests.run(
    () =>
      new Promise<Attachment>((resolve, reject) => {
        if (epoch !== sessionEpoch()) {
          reject(new ApiError("会话已切换，请重新选择附件。", 409));
          return;
        }
        const xhr = new XMLHttpRequest();
        let settled = false,
          idle: ReturnType<typeof setTimeout>;
        const finish = (error?: unknown, attachment?: Attachment) => {
          if (settled) return;
          settled = true;
          clearTimeout(idle);
          signal.removeEventListener("abort", cancel);
          if (error) reject(error);
          else resolve(attachment!);
        };
        const uncertain = () =>
          new ApiError("上传响应中断，结果暂不确定，请刷新记录核对。", 0, true);
        const cancel = () => {
          finish(signal.reason || new DOMException("Cancelled", "AbortError"));
          xhr.abort();
        };
        const touch = () => {
          clearTimeout(idle);
          idle = setTimeout(() => {
            finish(uncertain());
            xhr.abort();
          }, 60000);
        };
        xhr.open("POST", "/api/upload-file");
        xhr.withCredentials = true;
        xhr.setRequestHeader("X-Workspace-ID", workspace);
        xhr.setRequestHeader("X-Agent-Chat", "1");
        if (identity)
          xhr.setRequestHeader("X-App-Session", identity.generation);
        xhr.timeout = 10 * 60_000;
        xhr.upload.onprogress = (event) => {
          touch();
          if (event.lengthComputable) progress(event.loaded, event.total);
        };
        xhr.onload = () => {
          if (epoch !== sessionEpoch()) {
            finish(
              new ApiError("会话已切换，上传结果请在原会话核对。", 409, true),
            );
            return;
          }
          let data: Attachment & { error?: string };
          try {
            data = JSON.parse(xhr.responseText);
          } catch {
            finish(uncertain());
            return;
          }
          if (xhr.status === 401) void reportUnauthorized();
          if (xhr.status < 200 || xhr.status >= 300) {
            finish(
              new ApiError(
                data.error || `上传失败（${xhr.status}）`,
                xhr.status,
                xhr.status >= 500,
              ),
            );
          } else if (!data.id) finish(uncertain());
          else finish(undefined, data);
        };
        xhr.onerror = xhr.ontimeout = () => finish(uncertain());
        xhr.onabort = () => finish(signal.reason || uncertain());
        signal.addEventListener("abort", cancel, { once: true });
        if (signal.aborted) {
          cancel();
          return;
        }
        const form = new FormData();
        form.append("file", file);
        form.append("chat_session_id", session);
        touch();
        xhr.send(form);
      }),
    { signal, priority: "foreground" },
  );
};

export async function uploadAttachmentBatch(
  files: File[],
  {
    session,
    workspace,
    signal,
    changed,
    uploaded,
    transport = uploadFile,
  }: {
    session: string;
    workspace: string;
    signal: AbortSignal;
    changed: (index: number, row: UploadProgress) => void;
    uploaded: (file: Attachment, index: number) => void;
    transport?: FileUpload;
  },
) {
  // Validate all selected files before submitting any of them.
  if (files.some((file) => file.size > 20 * 1024 * 1024))
    throw Error("单个附件不能超过 20 MB");
  let next = 0;
  const failures: unknown[] = [];
  files.forEach((file, index) =>
    changed(index, {
      name: file.name,
      loaded: 0,
      total: file.size,
      state: "queued",
    }),
  );
  const worker = async () => {
    while (next < files.length && !signal.aborted) {
      const index = next++,
        file = files[index];
      let loaded = 0,
        total = file.size;
      const update = (state: UploadProgress["state"]) =>
        changed(index, { name: file.name, loaded, total, state });
      update("uploading");
      try {
        const attachment = await transport(
          file,
          session,
          workspace,
          signal,
          (bytes, size) => {
            loaded = bytes;
            total = size;
            update(bytes >= size ? "processing" : "uploading");
          },
        );
        loaded = total;
        update("complete");
        uploaded(attachment, index);
      } catch (error) {
        update(signal.aborted ? "cancelled" : "failed");
        failures.push(error);
      }
    }
  };
  await Promise.all([worker(), worker()]);
  if (signal.aborted) {
    for (let index = next; index < files.length; index++)
      changed(index, {
        name: files[index].name,
        loaded: 0,
        total: files[index].size,
        state: "cancelled",
      });
    throw signal.reason;
  }
  if (failures.length) throw failures[0];
}
