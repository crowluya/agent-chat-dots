import { useGallery } from "./chat-controls";
import { useEffect, useRef, useState } from "react";
import { api, errorText, jsonBody } from "./api";
import { t } from "./i18n";
import { Modal } from "./ui";
import { useViewport, usePageVisible } from "./use-viewport";
import type { OrcaFile, OrcaOptions } from "./orca-chat-model";

const chunkBytes = 384 * 1024;
const fileLimit = 50 * 1024 * 1024;

function base64(bytes: Uint8Array) {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 8192)
    binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(binary);
}

export async function uploadOrcaFile(
  endpoint: string,
  workspace: string,
  file: File,
  progress: (percent: number) => void,
  signal: AbortSignal,
): Promise<OrcaFile> {
  if (file.size > fileLimit) throw Error(t("附件不能超过 50 MB。"));
  const name = file.name || "clipboard.png";
  const request = <T,>(action: string, input: object) =>
    api<T>(endpoint + "/" + action, workspace, { ...jsonBody(input), signal });
  const { id } = await request<{ id: string }>("attach-start", {
    name,
    size: file.size,
  });
  try {
    let offset = 0;
    do {
      signal.throwIfAborted();
      const chunk = new Uint8Array(
        await file.slice(offset, offset + chunkBytes).arrayBuffer(),
      );
      await request("attach-append", { id, offset, content: base64(chunk) });
      offset += chunk.length;
      progress(file.size ? Math.round((offset / file.size) * 100) : 100);
    } while (offset < file.size);
    return await request<OrcaFile>("attach-commit", { id });
  } catch (error) {
    void api(endpoint + "/attach-abort", workspace, jsonBody({ id })).catch(
      () => {},
    );
    throw error;
  }
}

function OrcaImageTile({
  file,
  load,
  localSource,
  onOpen,
}: {
  file: OrcaFile;
  load: (id: string) => Promise<string>;
  localSource?: string;
  onOpen: () => void;
}) {
  const { ref, visible } = useViewport();
  const pageVisible = usePageVisible();
  const [source, setSource] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (localSource || source || failed || !visible || !pageVisible) return;
    let active = true;
    void load(file.id)
      .then((value) => {
        if (active) setSource(value);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [file.id, load, localSource, source, failed, visible, pageVisible]);
  const src = localSource || source;
  return (
    <div ref={ref} className="orca-image-tile">
      <button
        type="button"
        className="image-attachment"
        title={file.name}
        aria-label={t("预览{0}", [file.name])}
        onClick={() => {
          if (failed) {
            setSource("");
            setFailed(false);
          }
          onOpen();
        }}
      >
        {src && !failed ? (
          <img src={src} alt={file.name} onError={() => setFailed(true)} />
        ) : failed ? (
          <span>{t("图片加载失败，点击重试")}</span>
        ) : (
          <span role="status">{t("图片加载中…")}</span>
        )}
      </button>
    </div>
  );
}

export function OrcaFiles({
  gallery,
  files,
  load,
  onRemove,
  disabled,
  thumbnail,
}: {
  gallery?: OrcaFile[];
  files?: OrcaFile[];
  load?: (id: string) => Promise<string>;
  onRemove?: (id: string) => void;
  disabled?: boolean;
  thumbnail?: (id: string) => string | undefined;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const version = useRef(0);
  const [zoom, setZoom] = useState(false);
  const [preview, setPreview] = useState<{
    file: OrcaFile;
    src?: string;
    error?: string;
  }>();
  useEffect(
    () => () => {
      version.current++;
    },
    [],
  );
  async function open(file: OrcaFile) {
    if (!load) return;
    const now = ++version.current;
    setZoom(false);
    const local = thumbnail?.(file.id);
    setPreview({ file, src: local });
    if (!dialog.current?.open) dialog.current?.showModal();
    if (local) return;
    try {
      const src = await load(file.id);
      if (version.current === now) setPreview({ file, src });
    } catch (error) {
      if (version.current === now)
        setPreview({ file, error: errorText(error) });
    }
  }
  const slider = useGallery(preview ? gallery || [] : [], preview?.file.id, zoom, open);
  if (!files?.length) return null;
  return (
    <div className="orca-file-list">
      {files.map((file) => (
        <div
          className={
            file.image && load && !file.localOnly
              ? "orca-image-attachment"
              : "orca-file-chip"
          }
          key={file.id}
        >
          {file.image && load && !file.localOnly ? (
            <OrcaImageTile
              file={file}
              load={load}
              localSource={thumbnail?.(file.id)}
              onOpen={() => void open(file)}
            />
          ) : (
            <span title={file.name}>{file.name}</span>
          )}
          {onRemove && (
            <button
              type="button"
              className="text-button orca-remove-file"
              disabled={disabled}
              aria-label={t("移除附件 {0}", [file.name])}
              onClick={() => onRemove(file.id)}
            >
              ×
            </button>
          )}
        </div>
      ))}
      {load && (
        <dialog
          ref={dialog}
          className="orca-file-preview chat-image-reader"
          {...slider.gestures}
          aria-label={preview?.file.name}
          onClose={() => {
            version.current++;
            setPreview(undefined);
            setZoom(false);
          }}
        >
          <div className="orca-composer-toolbar">
            <strong>{preview?.file.name}</strong>
            {preview?.src && (
              <>
                <button
                  type="button"
                  className="button"
                  onClick={() => setZoom((value) => !value)}
                >
                  {zoom ? t("适应窗口") : t("原始尺寸")}
                </button>
                <a
                  className="button"
                  href={preview.src}
                  download={preview.file.name}
                >
                  {t("下载原文件")}
                </a>
              </>
            )}
            <button
              type="button"
              className="button"
              onClick={() => dialog.current?.close()}
            >
              {t("关闭")}
            </button>
          </div>
          {slider.controls}
          {preview?.error ? (
            <div role="alert">
              <p>{preview.error}</p>
              <button
                type="button"
                className="button"
                onClick={() => void open(preview.file)}
              >
                {t("重新加载")}
              </button>
            </div>
          ) : preview?.src ? (
            <div
              className={`image-preview-canvas ${zoom ? "original-size" : ""}`}
            >
              <img
                className="file-preview-image"
                src={preview.src}
                alt={preview.file.name}
                onError={() =>
                  setPreview({ file: preview.file, error: t("图片无法解码") })
                }
              />
            </div>
          ) : (
            preview && <p role="status">{t("正在加载预览…")}</p>
          )}
        </dialog>
      )}
    </div>
  );
}

export function OrcaModelSettings({
  options,
  loading,
  disabled,
  issue,
  onClose,
  onChange,
}: {
  options?: OrcaOptions;
  loading?: boolean;
  disabled?: boolean;
  issue: string;
  onClose: () => void;
  onChange: (key: "model" | "effort", value: string) => void;
}) {
  const model = options?.models.find((item) => item.id === options.model);
  const efforts = model?.efforts || [];
  return (
    <Modal
      title={t("选择模型")}
      onClose={onClose}
      className="orca-model-dialog"
    >
      {options?.models.length ? (
        <>
          <label>
            {t("模型")}
            <select
              value={options.model}
              disabled={loading || disabled}
              onChange={(event) => onChange("model", event.target.value)}
            >
              {!model && (
                <option value={options.model}>
                  {options.model || t("默认")}
                </option>
              )}
              {options.models.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          {efforts.length > 0 && (
            <label>
              {t("推理强度")}
              <select
                value={options.effort}
                disabled={loading || disabled}
                onChange={(event) => onChange("effort", event.target.value)}
              >
                {!efforts.some((item) => item.id === options.effort) && (
                  <option value={options.effort}>
                    {options.effort || t("默认")}
                  </option>
                )}
                {efforts.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      ) : (
        <p role="status">
          {t(loading ? "正在读取模型…" : "当前会话未提供模型选项。")}
        </p>
      )}
      {issue && (
        <p className="orca-composer-feedback" role="alert">
          {issue}
        </p>
      )}
    </Modal>
  );
}
