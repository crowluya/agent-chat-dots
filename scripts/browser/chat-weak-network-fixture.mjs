// Built-app-only weak-network adapter. All writes are synthetic and local.
import { createServer } from "node:http";
import { Readable } from "node:stream";
process.argv.push("--chat-prefetch", "--chat-handoff", "--inline-composer");
await import("./chat-navigation-fixture.mjs");
const origin = "http://127.0.0.1:4485";
const holds = new Set(),
  waiters = new Map(),
  writes = [],
  requests = [],
  histories = [],
  denied = new Set(),
  historyStatuses = new Map(),
  traffic = [],
  unpublished = new Set();
let failure = 0,
  malformed = false,
  partial = false,
  restore = false;
const json = (res, value, status = 200) => {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(value));
};
const gate = async (key, res) => {
  if (!holds.has(key)) return;
  await new Promise((resolve) => {
    const set = waiters.get(key) || new Set();
    set.add(resolve);
    waiters.set(key, set);
    res.once("close", () => {
      set.delete(resolve);
      resolve();
    });
  });
};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, origin),
    p = url.pathname;
  try {
    if (p === "/__qa/weak-network") {
      if (url.searchParams.has("reset")) {
        holds.clear();
        for (const set of waiters.values()) for (const done of set) done();
        waiters.clear();
        writes.length = 0;
        requests.length = 0;
        histories.length = 0;
        denied.clear();
        failure = 0;
        malformed = false;
        partial = false;
        restore = false;
        historyStatuses.clear();
        traffic.length = 0;
        unpublished.clear();
      }
      for (const key of url.searchParams.getAll("hold")) holds.add(key);
      for (const key of url.searchParams.getAll("release")) {
        holds.delete(key);
        for (const done of waiters.get(key) || []) done();
        waiters.delete(key);
      }
      if (url.searchParams.has("failure"))
        failure = Number(url.searchParams.get("failure"));
      if (url.searchParams.has("malformed"))
        malformed = url.searchParams.get("malformed") === "1";
      for (const k of url.searchParams.getAll("deny")) denied.add(k);
      for (const k of url.searchParams.getAll("allow")) denied.delete(k);
      for (const k of url.searchParams.getAll("hide")) unpublished.add(k);
      for (const k of url.searchParams.getAll("show")) {
        unpublished.delete(k);
        for (const row of writes)
          if (`${row.kind}:${row.id}` === k) row.published = true;
      }
      if (url.searchParams.has("restore"))
        restore = url.searchParams.get("restore") === "1";
      if (url.searchParams.has("partial"))
        partial = url.searchParams.get("partial") === "1";
      for (const item of url.searchParams.getAll("historyStatus")) {
        const [kind, id, status] = item.split(":");
        if (Number(status) === 200) historyStatuses.delete(`${kind}:${id}`);
        else historyStatuses.set(`${kind}:${id}`, Number(status));
      }
      return json(res, {
        holds: [...holds],
        writes,
        requests,
        histories,
        traffic,
      });
    }
    if (
      req.method === "DELETE" &&
      p.endsWith("/turns/weak-restore/edit-draft")
    ) {
      traffic.push({ method: req.method, path: p, at: Date.now() });
      await gate("group:44444444-4444-4444-8444-444444444444:restore", res);
      if (res.destroyed) return;
      restore = false;
      return json(res, { consumed: true });
    }
    const direct = /^\/api\/chat\/sessions\/([^/]+)\/messages(?:\/page)?$/.exec(
      p,
    );
    const group = /^\/app\/groups\/([^/]+)\/(messages|conversation)$/.exec(p);
    const id = direct?.[1] || group?.[1],
      kind = direct ? "direct" : "group";
    if (id && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const payload = JSON.parse(body),
        n = writes.length + 1;
      const duplicate =
        group &&
        writes.find(
          (w) =>
            w.kind === kind &&
            w.id === id &&
            w.payload.client_id === payload.client_id,
        );
      const row = duplicate || {
        kind,
        id,
        payload,
        n,
        received: Date.now(),
        message: {
          id: `weak-${kind}-${n}`,
          role: "user",
          content: payload.content,
          created_at: new Date().toISOString(),
          ...(direct
            ? { chat_session_id: id }
            : {
                client_id: payload.client_id,
                seq: 10_000 + n,
                speaker: "Me",
                turn_id: `weak-turn-${n}`,
                topic_id: payload.topic_id || `weak-${kind}-${n}`,
              }),
        },
      };
      requests.push({ kind, id, payload, n, received: Date.now() });
      if (!duplicate) {
        row.published = !unpublished.has(`${kind}:${id}`);
        row.bound =
          direct && partial
            ? (payload.attachment_ids || []).slice(0, 1)
            : payload.attachment_ids || [];
        row.message.attachments = await Promise.all(
          row.bound.map(async (id) =>
            (await fetch(origin + `/api/attachments/${id}`)).json(),
          ),
        );
      }
      if (!duplicate && !(failure >= 400 && failure < 500)) writes.push(row);
      await gate(`${kind}:${id}:send`, res);
      if (res.destroyed) return;
      row.acknowledged = Date.now();
      if (failure)
        return json(res, { error: "synthetic lost acknowledgement" }, failure);
      if (malformed) return json(res, kind === "direct" ? null : {}, 202);
      return json(
        res,
        direct
          ? {
              message_id: row.message.id,
              task_id: `weak-task-${n}`,
              created_at: row.message.created_at,
              attachment_ids: row.bound || [],
              queued: true,
            }
          : { turn_id: `weak-turn-${row.n}`, message: row.message },
        202,
      );
    }
    if (id && req.method === "GET") {
      const trace = {
        kind,
        id,
        path: req.url,
        started: Date.now(),
        finished: false,
      };
      histories.push(trace);
      res.once("close", () => {
        trace.finished = res.writableFinished;
        trace.ended = Date.now();
      });
      await gate(`${kind}:${id}:history`, res);
      if (res.destroyed) return;
      if (denied.has(`${kind}:${id}`))
        return json(res, { error: "synthetic permission revoked" }, 403);
      if (historyStatuses.has(`${kind}:${id}`))
        return json(
          res,
          { error: "synthetic history unavailable" },
          historyStatuses.get(`${kind}:${id}`),
        );
      const response = await fetch(origin + req.url),
        value = await response.json();
      if (!response.ok) return json(res, value, response.status);
      const rows = writes
        .filter((w) => w.kind === kind && w.id === id && w.published !== false)
        .map((w) => w.message);
      if (
        !url.searchParams.has("before_id") &&
        !url.searchParams.has("before") &&
        !url.searchParams.has("after")
      ) {
        value.messages = [...(value.messages || []), ...rows];
        if (group && rows.length) value.latest_seq = rows.at(-1).seq;
      }
      if (group && url.searchParams.has("after")) {
        const after = Number(url.searchParams.get("after")),
          through = Number(url.searchParams.get("through") || Infinity);
        value.messages = [
          ...(value.messages || []),
          ...rows.filter((m) => m.seq > after && m.seq <= through),
        ];
        value.next_after = null;
      }
      if (group && restore && id === "44444444-4444-4444-8444-444444444444")
        value.draft_restores = [
          {
            id: "weak-restore",
            content: "recovered queue text",
            agent_id: "ee8f7474-7406-4178-b8bc-5085f62f9ec2",
            project_id: null,
            topic_id: "restored-topic",
            preparation_id: "restored-preparation",
            quoted_message: {
              id: "restored-quote",
              speaker: "Member",
              content: "quoted parent",
            },
            attachments: [
              {
                id: "66666666-6666-4666-8666-666666666662",
                filename: "report.md",
                content_type: "text/markdown",
                size_bytes: 180,
              },
            ],
          },
        ];
      return json(res, value);
    }
    if (req.method !== "GET" && /upload-file|attachments|prepare/.test(p))
      traffic.push({ method: req.method, path: p, at: Date.now() });
    const response = await fetch(origin + req.url, {
      method: req.method,
      headers: {
        "Content-Type": req.headers["content-type"] || "application/json",
      },
      ...(req.method !== "GET" && req.method !== "HEAD"
        ? { body: Readable.toWeb(req), duplex: "half" }
        : {}),
    });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body)
      Readable.fromWeb(response.body)
        .on("error", (error) => res.destroy(error))
        .pipe(res);
    else res.end();
  } catch (error) {
    if (!res.headersSent) json(res, { error: error.message }, 500);
    else res.end();
  }
});
server.listen(4488, "127.0.0.1", () =>
  console.log(`Weak-network fixture http://127.0.0.1:4488 pid=${process.pid}`),
);
process.on("SIGTERM", () => {
  for (const list of waiters.values()) for (const done of list) done();
  server.closeAllConnections();
  server.close();
});
