// Synthetic files only; used by chat-navigation-fixture.mjs --large-preview.
const session = "33333333-3333-4333-8333-333333333333";
const html = Buffer.from(
  '<!doctype html><h1 id="large-ready">Large HTML preview ready</h1><script>parent.document.body.dataset.previewAttack="unsafe"</script><!--' +
    "x".repeat(3 * 1024 * 1024) +
    "-->",
);
const small = Buffer.from('<h1 id="small-ready">Small HTML preview ready</h1>');
const files = [
  { filename: "large-report.html", size_bytes: html.length },
  { filename: "unknown-size.html", size_bytes: 0 },
  { filename: "small-report.html", size_bytes: small.length },
  { filename: "too-large.html", size_bytes: 33 * 1024 * 1024 },
].map((f, i) => ({
  ...f,
  id: `77777777-7777-4777-8777-${String(i + 1).padStart(12, "0")}`,
  content_type: "text/html",
}));
const reads = [];
let status = 200,
  chunkDelay = 100;
const json = (res, data, status = 200) => {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(data));
};
export async function handle(req, res, url) {
  const p = url.pathname;
  if (p === "/__qa/large-preview") {
    if (url.searchParams.has("status"))
      status = Number(url.searchParams.get("status"));
    if (url.searchParams.has("chunkDelay"))
      chunkDelay = Number(url.searchParams.get("chunkDelay"));
    json(res, { reads, files });
    return true;
  }
  if (p === `/api/chat/sessions/${session}/messages/page`) {
    json(res, {
      messages: [
        {
          id: "large-preview-message",
          chat_session_id: session,
          role: "assistant",
          content: "Preview fixture files",
          created_at: "2026-11-06T00:00:00Z",
          attachments: files,
        },
      ],
      has_more: false,
      limit: 20,
    });
    return true;
  }
  const file = files.find(
    (f) =>
      p === `/api/attachments/${f.id}` ||
      p.startsWith(`/api/attachments/${f.id}/`),
  );
  if (!file) return false;
  const row = {
    path: p,
    at: Date.now(),
    bytes: 0,
    finished: false,
    aborted: false,
  };
  reads.push(row);
  if (status !== 200) {
    json(res, { error: "Access denied" }, status);
    return true;
  }
  if (p === `/api/attachments/${file.id}`) {
    json(res, file);
    return true;
  }
  if (file.filename === "unknown-size.html" && p.endsWith("/content")) {
    json(res, { error: "Preview size limit" }, 413);
    return true;
  }
  const payload = file.filename === "small-report.html" ? small : html;
  res.writeHead(200, {
    "content-type": "text/html",
    "cache-control": "no-store",
    ...(file.filename === "unknown-size.html"
      ? {}
      : { "content-length": payload.length }),
    ...(p.endsWith("/download")
      ? { "content-disposition": `attachment; filename="${file.filename}"` }
      : {}),
  });
  let timer;
  res.on("close", () => {
    clearTimeout(timer);
    row.aborted = !row.finished;
  });
  const send = () => {
    if (res.destroyed) return;
    const end = Math.min(row.bytes + 65536, payload.length);
    res.write(payload.subarray(row.bytes, end));
    row.bytes = end;
    if (end === payload.length) {
      row.finished = true;
      res.end();
    } else timer = setTimeout(send, chunkDelay);
  };
  send();
  return true;
}
