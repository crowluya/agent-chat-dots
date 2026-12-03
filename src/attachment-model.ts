import { t as translate } from "./i18n.ts";
import type { Attachment } from "./api";
// Text whitelist mirrors Multica file.go:isTextPreviewable / editor/utils/preview.ts.
const textExtensions = new Set(
  "md markdown txt log csv tsv html htm json jsonl ndjson xml yml yaml toml ini conf dockerfile makefile gitignore sh bash zsh py rb go rs ts tsx js jsx mjs cjs css scss sass less sql java kt swift c cc cpp h hpp cs php lua vim".split(
    " ",
  ),
);
export function previewKind(
  file: Pick<Attachment, "content_type" | "filename">,
) {
  const mime = file.content_type.split(";")[0].trim().toLowerCase();
  const ext = file.filename.toLowerCase().split(".").at(-1) || "";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  // Generic binary uploads commonly lose their media MIME type upstream.
  if (["application/octet-stream", "binary/octet-stream", ""].includes(mime)) {
    if (["mp4", "webm", "mov", "m4v", "ogv"].includes(ext)) return "video";
    if (
      ["mp3", "wav", "m4a", "aac", "oga", "ogg", "flac", "opus"].includes(ext)
    )
      return "audio";
  }
  if (["md", "markdown", "mdown"].includes(ext) || /markdown/.test(mime))
    return "markdown";
  if (["html", "htm"].includes(ext) || mime === "text/html") return "html";
  if (
    mime.startsWith("text/") ||
    textExtensions.has(ext) ||
    /^(application\/(json|javascript|xml|x-yaml|yaml|toml|x-sh))$/.test(mime)
  )
    return "text";
  return null;
}
export function mediaPreviewURL(
  file: Pick<Attachment, "id">,
  workspace: string,
) {
  return `/app/attachments/${encodeURIComponent(file.id)}/media?workspace_id=${encodeURIComponent(workspace)}`;
}
export function previewError(status: number) {
  return status === 413
    ? translate("文件超出预览大小限制，请下载原文件查看。")
    : status === 415
      ? translate("此文件不支持直接预览，可下载后查看。")
      : status === 401
        ? translate("登录已过期，请重新登录后查看文件。")
        : status === 403 || status === 404
          ? translate("文件不存在或你没有访问权限。")
          : translate("文件加载失败，请重试。");
}
// Used inside a script-disabled sandbox; CSP also blocks scripts and remote resources.
export function safeHTMLPreview(content: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'; script-src 'none'; connect-src 'none'; frame-src 'none'"><style>body{margin:20px;overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{overflow:auto}</style></head><body>${content}</body></html>`;
}
