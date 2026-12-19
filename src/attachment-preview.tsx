import { useGallery } from "./chat-controls";
import { usePreviewReading, useReadingScroll } from "./use-preview-reading";
import { HTMLReadingPreview } from "./html-reading-preview";
import { reportUnauthorized } from "./auth-loss.ts";
import { networkRequests } from "./request-scheduler";
import { usePageVisible, useViewport } from "./use-viewport";
import { t as translate } from "./i18n.ts";
import { createPortal } from "react-dom";
import { useAttachmentCache } from "./attachment-cache-provider";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { bytes, downloadAttachment, errorText, type Attachment } from "./api";
import type { AppContext } from "./live";
import { Avatar, Button, Icon, IconButton, Modal } from "./ui";
import { MessageText } from "./live-chat";
import { sessionEpoch, sessionIdentity } from "./browser-session";
import {
  AUTO_PREVIEW_BYTES,
  MANUAL_PREVIEW_BYTES,
  fetchPreviewBlob,
  PreviewLoadError,
  type PreviewProgress,
} from "./attachment-preview-load";
import { PreviewProgressRing } from "./preview-progress-ring";

export { previewKind } from "./attachment-model";
import { mediaPreviewURL, previewKind } from "./attachment-model";

export function useFile(
  file: Attachment,
  workspace: string,
  image: boolean,
  enabled = true,
  revision = 0,
  thumbnail = false,
  allowLarge = false,
) {
  const cache = useAttachmentCache();
  const key = `${workspace}:${file.id}:${file.size_bytes}:${file.content_type}:${image}:${thumbnail}:${allowLarge}:${revision}`;
  const cachedURL =
    image && !allowLarge && revision === 0
      ? cache?.imageURL(file, thumbnail)
      : undefined;
  const [state, setState] = useState(() => ({
    key,
    value: cachedURL || "",
    error: "",
    loading: !cachedURL,
    needsConsent: false,
    progress: undefined as PreviewProgress | undefined,
  }));
  const activeRequest = useRef<AbortController | null>(null);
  const loadedImage = useRef("");
  const denied = useRef("");
  const owned = useRef<{ key: string; url: string } | null>(null);
  useEffect(
    () => () => {
      if (owned.current?.key === key) {
        URL.revokeObjectURL(owned.current.url);
        owned.current = null;
      }
    },
    [key],
  );
  // Keep revocation listeners while offscreen. Visibility only controls reads.
  useEffect(
    () =>
      cache?.subscribe(
        file,
        image,
        () => {
          denied.current = key;
          activeRequest.current?.abort();
          loadedImage.current = "";
          if (owned.current?.key === key) {
            URL.revokeObjectURL(owned.current.url);
            owned.current = null;
          }
          setState({
            key,
            value: "",
            error: translate("附件不存在或无权访问，请重新打开会话。"),
            loading: false,
            needsConsent: false,
            progress: undefined,
          });
        },
        thumbnail,
      ),
    [cache, key],
  );
  useEffect(() => {
    if (!enabled) return;
    const warm =
      image && !allowLarge && revision === 0
        ? cache?.imageURL(file, thumbnail)
        : undefined;
    // Scrolling does not acquire a new resource: keep its already authorized
    // pixels. New component mounts still validate their cached acquisition.
    if (image && warm && loadedImage.current === key) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    const epoch = sessionEpoch(),
      identity = sessionIdentity();
    const assertCurrent = () => {
      if (sessionEpoch() !== epoch)
        throw new DOMException("Session changed", "AbortError");
    };
    denied.current = "";
    setState({
      key,
      value: warm || "",
      error: "",
      loading: !warm,
      needsConsent: false,
      progress: undefined,
    });
    void (async () => {
      try {
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(allowLarge ? 180000 : 65000),
        ]);
        const load = () =>
          fetchPreviewBlob(file, workspace, {
            image,
            thumbnail,
            allowLarge,
            signal,
            generation: identity?.generation,
            assertCurrent,
            onUnauthorized: () => void reportUnauthorized(),
            onProgress: (progress) => {
              if (!controller.signal.aborted)
                setState((old) => ({ ...old, progress }));
            },
          });
        const blob =
          cache && !allowLarge
            ? await cache.load(file, image, revision > 0, thumbnail)
            : await networkRequests.run(load, {
                signal,
                priority: thumbnail ? "background" : "foreground",
              });
        if (controller.signal.aborted || denied.current === key) return;
        assertCurrent();
        let value: string;
        if (image) {
          value = cache?.imageURL(file, thumbnail) || URL.createObjectURL(blob);
          if (!cache?.imageURL(file, thumbnail)) {
            if (owned.current) URL.revokeObjectURL(owned.current.url);
            owned.current = { key, url: value };
          }
          loadedImage.current = key;
        } else value = await blob.text();
        assertCurrent();
        if (!controller.signal.aborted && denied.current !== key)
          setState({
            key,
            value,
            error: "",
            loading: false,
            needsConsent: false,
            progress: undefined,
          });
      } catch (e) {
        if (!controller.signal.aborted && denied.current !== key) {
          const retained = image ? cache?.imageURL(file, thumbnail) : undefined;
          setState({
            key,
            value: retained || "",
            error: errorText(e),
            loading: false,
            needsConsent: e instanceof PreviewLoadError && e.needsConsent,
            progress: undefined,
          });
        }
      }
    })();
    return () => {
      controller.abort();
      if (activeRequest.current === controller) activeRequest.current = null;
    };
  }, [key, enabled, cache]);
  return state.key === key
    ? state
    : {
        value: cachedURL || "",
        error: "",
        loading: !cachedURL,
        needsConsent: false,
        progress: undefined,
      };
}
type AttachmentContext = {
  workspace: { id: string };
  notify: AppContext["notify"];
};
type PreviewContext = AttachmentContext & {
  management: { client: Pick<AppContext["management"]["client"], "context"> };
};

export function AttachmentCard({
  file,
  ctx,
  onOpen,
  inline = false,
  showFileType = false,
}: {
  file: Attachment;
  ctx: AttachmentContext;
  onOpen: (file: Attachment) => void;
  inline?: boolean;
  showFileType?: boolean;
}) {
  const kind = previewKind(file);
  const extension =
    showFileType && /\.([a-z0-9]{1,10})$/i.exec(file.filename)?.[1];
  const isImage = kind === "image";
  const [hover, setHover] = useState(false);
  const [decodeError, setDecodeError] = useState(false);
  useEffect(() => setDecodeError(false), [file.id, ctx.workspace.id]);
  const { ref, visible } = useViewport();
  const pageVisible = usePageVisible();
  const image = useFile(
    file,
    ctx.workspace.id,
    true,
    isImage && visible && pageVisible,
    0,
    true,
  );
  const thumbnailOnly = inline && isImage;
  const Container = thumbnailOnly ? "span" : "div";
  return (
    <Container
      className={thumbnailOnly ? "inline-issue-image" : "attachment-item"}
      ref={ref}
    >
      {isImage && (
        <button
          className="image-attachment"
          onClick={() => {
            setHover(false);
            onOpen(file);
          }}
          onMouseEnter={() => setHover(true)}
          onMouseLeave={() => setHover(false)}
          onFocus={() => setHover(true)}
          onBlur={() => setHover(false)}
          aria-label={translate("预览{0}", [file.filename])}
        >
          {image.loading ? (
            <span role="status">{translate("图片加载中…")}</span>
          ) : (image.error && !image.value) || decodeError ? (
            <span role="alert">
              {image.error || translate("图片无法解码")}{" "}
              {translate("点击打开或下载")}
            </span>
          ) : (
            <img
              src={image.value}
              alt={file.filename}
              onError={() => setDecodeError(true)}
            />
          )}
        </button>
      )}
      {isImage &&
        hover &&
        image.value &&
        !decodeError &&
        createPortal(
          <div className="attachment-hover-preview" role="tooltip">
            <img
              src={image.value}
              alt={translate("预览：{0}", [file.filename])}
            />
            <span>{file.filename}</span>
          </div>,
          document.body,
        )}
      {!thumbnailOnly && (
        <>
          <button className="file-card" onClick={() => onOpen(file)}>
            <Avatar icon="file" size="small" />
            <span>
              <strong>{file.filename}</strong>
              <small>
                {extension && extension.toUpperCase() + " · "}
                {bytes(file.size_bytes)} ·{" "}
                {kind === "video"
                  ? translate("播放视频")
                  : kind === "audio"
                    ? translate("播放音频")
                    : kind
                      ? translate("预览")
                      : translate("下载文件")}
              </small>
            </span>
            <Icon name="right" size={16} />
          </button>
          <IconButton
            icon="download"
            title={translate("下载{0}", [file.filename])}
            onClick={() =>
              void downloadAttachment(file, ctx.workspace.id).catch((e) =>
                ctx.notify(errorText(e)),
              )
            }
          />
        </>
      )}
    </Container>
  );
}
type FilePreviewProps = {
  gallery?: Attachment[];
  onNavigate?: (file: Attachment) => void;
  file: Attachment;
  ctx: PreviewContext;
  onClose: () => void;
  renderMarkdown?: (text: string) => ReactNode;
};
export function FilePreview(props: FilePreviewProps) {
  const context = props.ctx.management.client.context;
  return (
    <RememberedFilePreview
      key={JSON.stringify([
        context.connectionId,
        context.principalId,
        context.scopeId,
        context.generation,
        props.file.id,
        props.file.size_bytes,
        props.file.content_type,
      ])}
      {...props}
    />
  );
}
function RememberedFilePreview({
  file, ctx, onClose, renderMarkdown, gallery, onNavigate,
}: FilePreviewProps) {
  const kind = previewKind(file);
  const reading = usePreviewReading(
    ctx.management.client.context,
    `attachment:${file.id}`,
    JSON.stringify([file.size_bytes, file.content_type]),
  );
  const cache = useAttachmentCache();
  const [revision, setRevision] = useState(0);
  const fileKey = `${ctx.workspace.id}:${file.id}:${file.size_bytes}`;
  const [approvedKey, setApprovedKey] = useState("");
  const [pausedKey, setPausedKey] = useState("");
  const approved = approvedKey === fileKey && pausedKey !== fileKey;
  const text = kind === "html" || kind === "markdown" || kind === "text";
  const tooLarge = text && file.size_bytes > MANUAL_PREVIEW_BYTES;
  const [zoom, setZoom] = useState(reading.initial.originalSize);
  const slider = useGallery(gallery?.filter(f => previewKind(f) === "image") || [], file.id, zoom, onNavigate);
  const data = useFile(
    file,
    ctx.workspace.id,
    kind === "image",
    !!kind &&
      kind !== "video" &&
      kind !== "audio" &&
      !tooLarge &&
      pausedKey !== fileKey &&
      (!text || file.size_bytes <= AUTO_PREVIEW_BYTES || approved),
    revision,
    false,
    approved,
  );
  const [source, setSource] = useState(reading.initial.source);
  const [htmlReady, setHtmlReady] = useState("");
  const htmlKey = `${fileKey}:${revision}`;
  const needsClick =
    !approved &&
    ((text && (file.size_bytes > AUTO_PREVIEW_BYTES || data.needsConsent)) ||
      pausedKey === fileKey);
  const cancel = () => {
    setPausedKey(fileKey);
    setApprovedKey("");
  };
  const [decodeError, setDecodeError] = useState(false);
  const previewImage =
    kind === "image" ? data.value || cache?.imageURL(file, true) : undefined;
  const textScroll = useReadingScroll<HTMLElement>(
    reading,
    source || kind === "text" ? "source" : "preview",
    !data.loading && !data.error && !needsClick && !tooLarge,
  );
  const [imageLoaded, setImageLoaded] = useState("");
  const imageScroll = useReadingScroll(
    reading,
    "image",
    !!previewImage && imageLoaded === previewImage && !data.loading,
  );
  // Native dialog is a top-layer overlay, leaving the message scroller mounted
  // and stationary. Focus restoration uses preventScroll in Modal.
  return (
    <Modal
      className={kind === "image" ? "attachment-reader chat-image-reader" : "attachment-reader"}
      title={file.filename}
      onClose={onClose}
      wide
    >
      {slider.controls}
      <div className="file-preview-meta">
        <small>
          {file.content_type} · {bytes(file.size_bytes)}
        </small>
        {(kind === "html" || kind === "markdown") && (
          <Button
            onClick={() => {
              reading.update({ source: !source });
              setSource(!source);
              setHtmlReady("");
            }}
          >
            {source ? translate("查看预览") : translate("查看源文")}
          </Button>
        )}
        {kind === "image" && (
          <Button
            onClick={() => {
              reading.update({ originalSize: !zoom });
              setZoom(!zoom);
            }}
          >
            {zoom ? translate("适应窗口") : translate("原始尺寸")}
          </Button>
        )}
        <Button
          icon="download"
          onClick={() =>
            void downloadAttachment(file, ctx.workspace.id).catch((e) =>
              ctx.notify(errorText(e)),
            )
          }
        >
          {translate("下载原文件")}
        </Button>
      </div>
      {kind === "html" && !source && (
        <p className="preview-mode-note">
          {translate(
            "隔离预览 · 脚本与外部资源已停用，可查看源文或下载完整文件。",
          )}
        </p>
      )}
      {!kind ? (
        <p>{translate("此文件类型不支持预览，请下载后查看。")}</p>
      ) : kind === "video" || kind === "audio" ? (
        <MediaPreview
          key={`${ctx.workspace.id}:${file.id}`}
          file={file}
          workspace={ctx.workspace.id}
          kind={kind}
        />
      ) : tooLarge ? (
        <p role="alert">
          {translate("文件超过 32 MiB 预览上限，请下载原文件。")}
        </p>
      ) : needsClick ? (
        <div className="preview-manual-start">
          <Icon name="file" size={32} />
          <p>
            {translate(
              pausedKey === fileKey
                ? "已取消加载"
                : "文件超过 2 MiB，点击后加载预览。",
            )}
          </p>
          <Button
            icon="eye"
            onClick={() => {
              setApprovedKey(fileKey);
              setPausedKey("");
              setRevision((v) => v + 1);
              setHtmlReady("");
            }}
          >
            {translate("加载预览")}
          </Button>
          <small>{translate("手动预览支持最大 32 MiB 的文本文件。")}</small>
        </div>
      ) : kind === "image" && previewImage && !decodeError ? (
        <div
          {...slider.gestures}
          ref={imageScroll}
          className={`image-preview-canvas ${zoom ? "original-size" : ""}`}
        >
          <img
            className="file-preview-image"
            src={previewImage}
            alt={file.filename}
            onLoad={() => setImageLoaded(previewImage || "")}
            onError={() => setDecodeError(true)}
          />
          {data.loading && (
            <div className="image-preview-loading" role="status">
              <Icon name="loader" size={14} />
              {translate("正在加载清晰原图…")}
            </div>
          )}
          {!data.loading && data.error && (
            <div className="image-preview-error" role="alert">
              {data.error}
              <Button onClick={() => setRevision((v) => v + 1)}>
                {translate("重新加载")}
              </Button>
            </div>
          )}
        </div>
      ) : data.loading ? (
        <PreviewProgressRing
          progress={data.progress}
          onCancel={approved ? cancel : undefined}
        />
      ) : data.error || decodeError ? (
        <div role="alert">
          <p>{data.error || translate("图片无法解码，请下载原文件。")}</p>
          <Button
            onClick={() => {
              setDecodeError(false);
              setHtmlReady("");
              setRevision((v) => v + 1);
            }}
          >
            {translate("重新加载")}
          </Button>
        </div>
      ) : kind === "image" ? (
        <div
          {...slider.gestures}
          ref={imageScroll}
          className={`image-preview-canvas ${zoom ? "original-size" : ""}`}
        >
          <img
            className="file-preview-image"
            src={data.value}
            alt={file.filename}
            onLoad={() => setImageLoaded(previewImage || "")}
            onError={() => setDecodeError(true)}
          />
        </div>
      ) : source || kind === "text" ? (
        <pre
          ref={textScroll as import("react").RefObject<HTMLPreElement>}
          className="file-preview-text"
        >
          {data.value}
        </pre>
      ) : kind === "markdown" ? (
        <div
          ref={textScroll as import("react").RefObject<HTMLDivElement>}
          className="markdown-preview"
        >
          {renderMarkdown ? (
            renderMarkdown(data.value)
          ) : (
            <MessageText text={data.value} />
          )}
        </div>
      ) : (
        <div className="html-preview-stage">
          {htmlReady !== htmlKey && <PreviewProgressRing preparing />}
          <HTMLReadingPreview
            key={htmlKey}
            content={data.value}
            title={translate("HTML 预览：{0}", [file.filename])}
            reading={reading}
            onReady={() => setHtmlReady(htmlKey)}
          />
        </div>
      )}
    </Modal>
  );
}

function MediaPreview({
  file,
  workspace,
  kind,
}: {
  file: Attachment;
  workspace: string;
  kind: "video" | "audio";
}) {
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [revision, setRevision] = useState(0);
  const Player = kind;
  return (
    <div className={`media-preview media-preview-${kind}`}>
      <Player
        key={revision}
        className="attachment-player"
        src={mediaPreviewURL(file, workspace)}
        controls
        preload="metadata"
        playsInline
        aria-label={`${kind === "video" ? translate("视频") : translate("音频")}：${file.filename}`}
        onLoadedMetadata={() => setReady(true)}
        onError={() => setFailed(true)}
      />
      {failed ? (
        <div role="alert">
          <p>
            {translate(
              "无法播放：附件无权访问、已失效或浏览器不支持此编码。可重新加载或下载原文件。",
            )}
          </p>
          <Button
            onClick={() => {
              setFailed(false);
              setReady(false);
              setRevision((v) => v + 1);
            }}
          >
            {translate("重新加载")}
          </Button>
        </div>
      ) : !ready ? (
        <p role="status">{translate("正在读取媒体信息…")}</p>
      ) : null}
      <p className="preview-mode-note">
        {translate("点击播放，可拖动进度条；播放能力取决于浏览器支持的编码。")}
      </p>
    </div>
  );
}
