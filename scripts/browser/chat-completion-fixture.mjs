// Isolated frontend QA, no provider credentials or real agent dispatch.
let delay = 40,
  suffix = "检查测试结果后合并。",
  failure = false,
  held = false;
const requests = [],
  waiting = new Set();
const json = (res, value, status = 200) => {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(value));
};
export async function handle(req, res, url) {
  if (url.pathname === "/__qa/completion") {
    const q = url.searchParams;
    if (q.has("reset")) {
      requests.length = 0;
      delay = 40;
      suffix = "检查测试结果后合并。";
      failure = false;
      held = false;
      for (const done of waiting) done();
      waiting.clear();
    }
    if (q.has("delay")) delay = Number(q.get("delay"));
    if (q.has("suffix")) suffix = q.get("suffix");
    if (q.has("failure")) failure = q.get("failure") === "1";
    if (q.has("hold")) held = q.get("hold") === "1";
    if (q.has("release")) {
      held = false;
      for (const done of waiting) done();
      waiting.clear();
    }
    json(res, { requests });
    return true;
  }
  if (url.pathname !== "/app/chat/autocomplete") return false;
  let body = "";
  for await (const c of req) body += c;
  const input = JSON.parse(body),
    row = { ...input, at: Date.now(), cancelled: false };
  requests.push(row);
  const text = suffix,
    fail = failure;
  res.once("close", () => {
    if (!res.writableEnded) row.cancelled = true;
  });
  if (held)
    await new Promise((resolve) => {
      waiting.add(resolve);
      res.once("close", () => {
        waiting.delete(resolve);
        resolve();
      });
    });
  else await new Promise((resolve) => setTimeout(resolve, delay));
  if (!res.destroyed) {
    row.completed = true;
    json(
      res,
      fail
        ? { error: "synthetic provider outage" }
        : { available: true, suffix: text },
      fail ? 503 : 200,
    );
  }
  return true;
}
