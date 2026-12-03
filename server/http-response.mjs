import { gzipSync } from "node:zlib";

export function acceptsGzip(value = "") {
  const encodings = String(value)
    .toLowerCase()
    .split(",")
    .map((part) => {
      const [name, ...parameters] = part.trim().split(";");
      const q = parameters.find((p) => p.trim().startsWith("q="));
      return { name, quality: q ? Number(q.trim().slice(2)) : 1 };
    });
  return (
    (
      encodings.find((e) => e.name === "gzip") ||
      encodings.find((e) => e.name === "*")
    )?.quality > 0
  );
}

export function sendBuffer(req, res, status, headers, content) {
  const canCompress =
    /^(text\/|application\/(json|javascript|.*\+json)|image\/svg\+xml)/i.test(
      headers["Content-Type"] || headers["content-type"] || "",
    );
  const compress =
    content.length >= 1024 &&
    canCompress &&
    acceptsGzip(req.headers["accept-encoding"]);
  const payload = compress ? gzipSync(content, { level: 3 }) : content;
  res.writeHead(status, {
    ...headers,
    ...(canCompress ? { Vary: "Accept-Encoding" } : {}),
    ...(compress ? { "Content-Encoding": "gzip" } : {}),
    "Content-Length": payload.length,
  });
  res.end(req.method === "HEAD" ? undefined : payload);
}
