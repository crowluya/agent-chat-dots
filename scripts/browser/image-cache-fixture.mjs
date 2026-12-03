// Isolated real image bytes and delayed HTTP reads. No native workspace writes.
import sharp from "sharp";
const original = await sharp({
  create: { width: 1600, height: 1000, channels: 3, background: "#47aa87" },
})
  .png()
  .toBuffer();
const thumbnail = await sharp(original)
  .resize({ width: 320 })
  .jpeg()
  .toBuffer();
const files = ["private-photo.png", "group-photo.png"].map(
  (filename, index) => ({
    id: `88888888-8888-4888-8888-${String(index + 1).padStart(12, "0")}`,
    filename,
    content_type: "image/png",
    size_bytes: original.length,
  }),
);
const reads = [];
let originalDelay = 3500,
  metadataDelay = 0,
  status = 200,
  target = "";
const json = (res, data, code = 200) => {
  res.writeHead(code, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(data));
};
const rows = (group) =>
  Array.from({ length: 35 }, (_, index) => ({
    id: `${group ? "group" : "private"}-image-message-${index}`,
    seq: index + 1,
    chat_session_id: "33333333-3333-4333-8333-333333333333",
    role: "assistant",
    speaker: "Mika",
    content:
      index === 34
        ? "Cached photo"
        : `Message ${index + 1}\n` +
          "Scroll history to verify cached images. ".repeat(35),
    created_at: new Date(1793926800000 + index * 1000).toISOString(),
    ...(index === 34 ? { attachments: [files[group ? 1 : 0]] } : {}),
  }));
export async function handle(req, res, url) {
  const p = url.pathname;
  if (p === "/__qa/image-cache") {
    if (url.searchParams.has("originalDelay"))
      originalDelay = Number(url.searchParams.get("originalDelay"));
    if (url.searchParams.has("metadataDelay"))
      metadataDelay = Number(url.searchParams.get("metadataDelay"));
    if (url.searchParams.has("status"))
      status = Number(url.searchParams.get("status"));
    if (url.searchParams.has("target")) target = url.searchParams.get("target");
    json(res, { reads, files });
    return true;
  }
  if (/\/api\/chat\/sessions\/[^/]+\/messages\/page$/.test(p)) {
    json(res, { messages: rows(false), has_more: false, limit: 35 });
    return true;
  }
  if (/\/app\/groups\/[^/]+\/conversation$/.test(p)) {
    json(res, {
      backend: "issue",
      issue_id: "image-cache-record",
      identifier: "QA-IMAGE",
      phase: "ready",
      messages: rows(true),
      turns: [],
      has_more: false,
      latest_seq: 35,
    });
    return true;
  }
  const file = files.find((f) => p.includes(f.id));
  if (!file) return false;
  const kind = p.endsWith("/thumbnail")
    ? "thumbnail"
    : p.endsWith("/download")
      ? "original"
      : "metadata";
  const row = {
    file: file.filename,
    kind,
    started: Date.now(),
    complete: false,
    aborted: false,
  };
  reads.push(row);
  let timer;
  res.on("close", () => {
    clearTimeout(timer);
    row.aborted = !row.complete;
  });
  const respond = () => {
    if (res.destroyed) return;
    row.complete = true;
    if (status !== 200 && (!target || target === file.filename))
      return json(res, { error: "Image permission unavailable" }, status);
    if (kind === "metadata") return json(res, file);
    const bytes = kind === "thumbnail" ? thumbnail : original;
    res.writeHead(200, {
      "content-type": kind === "thumbnail" ? "image/jpeg" : "image/png",
      "content-length": bytes.length,
      "cache-control": "no-store",
    });
    res.end(bytes);
  };
  timer = setTimeout(
    respond,
    kind === "original"
      ? originalDelay
      : kind === "metadata"
        ? metadataDelay
        : 0,
  );
  return true;
}
