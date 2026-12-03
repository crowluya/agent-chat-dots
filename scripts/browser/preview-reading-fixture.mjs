import sharp from "sharp";
const md = Buffer.from(
  Array.from(
    { length: 160 },
    (_, i) =>
      `## Section ${i + 1}\n\nReading marker ${i + 1}. Keep the exact location when reopening a file.\n\n` +
      "A paragraph for preview state. ".repeat(12),
  ).join("\n\n"),
);
const html = Buffer.from(
  `<h1>Remember HTML reading</h1><script>parent.document.body.dataset.previewAttack='unsafe';fetch('/__qa/attack')</script><img src="/__qa/attack" onerror="parent.document.body.dataset.previewAttack='image'">` +
    Array.from(
      { length: 150 },
      (_, i) =>
        `<section style="height:120px;border-bottom:1px solid #bbb"><h2>HTML marker ${i + 1}</h2><p>Remember my reading position.</p></section>`,
    ).join(""),
);
const text = Buffer.from(
  Array.from(
    { length: 500 },
    (_, i) => `Line ${i + 1}: ` + "source reading ".repeat(30),
  ).join("\n"),
);
const image = await sharp({
  create: { width: 1600, height: 1400, channels: 3, background: "#519eab" },
})
  .png()
  .toBuffer();
const thumb = await sharp(image).resize({ width: 320 }).jpeg().toBuffer();
const payloads = [md, html, image, text, md];
const files = [
  ["reading.md", "text/markdown"],
  ["reading.html", "text/html"],
  ["reading.png", "image/png"],
  ["reading.txt", "text/plain"],
  ["other.md", "text/markdown"],
].map(([filename, content_type], i) => ({
  id: `99999999-9999-4999-8999-${String(i + 1).padStart(12, "0")}`,
  filename,
  content_type,
  size_bytes: payloads[i].length,
}));
let attacks = 0,
  denied = false;
const json = (res, value, status = 200) => {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(value));
};
const rows = () => [
  {
    id: "reading-fixture-message",
    seq: 1,
    chat_session_id: "33333333-3333-4333-8333-333333333333",
    role: "assistant",
    speaker: "Mika",
    content: "Reading state fixture",
    created_at: "2026-11-06T02:30:00Z",
    attachments: files,
  },
];
export async function handle(req, res, url) {
  const p = url.pathname;
  if (p === "/__qa/attack") {
    attacks++;
    json(res, {});
    return true;
  }
  if (p === "/__qa/preview-reading") {
    if (url.searchParams.has("denied"))
      denied = url.searchParams.get("denied") === "true";
    json(res, { files, attacks });
    return true;
  }
  if (/\/api\/chat\/sessions\/[^/]+\/messages\/page$/.test(p)) {
    json(res, { messages: rows(), has_more: false, limit: 20 });
    return true;
  }
  if (/\/app\/groups\/[^/]+\/conversation$/.test(p)) {
    json(res, {
      backend: "issue",
      issue_id: "reading-record",
      identifier: "QA-READING",
      phase: "ready",
      messages: rows(),
      turns: [],
      has_more: false,
      latest_seq: 1,
    });
    return true;
  }
  const index = files.findIndex((f) => p.includes(f.id));
  if (index < 0) return false;
  if (denied) {
    json(res, { error: "permission revoked" }, 403);
    return true;
  }
  if (p === `/api/attachments/${files[index].id}`) {
    json(res, files[index]);
    return true;
  }
  const payload = p.endsWith("/thumbnail") ? thumb : payloads[index];
  res.writeHead(200, {
    "content-type": p.endsWith("/thumbnail")
      ? "image/jpeg"
      : files[index].content_type,
    "content-length": payload.length,
    "cache-control": "no-store",
  });
  res.end(payload);
  return true;
}
