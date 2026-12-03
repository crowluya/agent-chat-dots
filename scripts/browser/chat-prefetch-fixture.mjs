const S = "33333333-3333-4333-8333-333333333333",
  G = "44444444-4444-4444-8444-444444444444";
export const directIDs = [
  S,
  "33333333-3333-4333-8333-333333333334",
  "33333333-3333-4333-8333-333333333335",
];
export const groupIDs = [G, "44444444-4444-4444-8444-444444444445"];
let delay = 200,
  active = 0,
  maxActive = 0;
const reads = [],
  versions = new Map([...directIDs, ...groupIDs].map((id) => [id, 1]));
const handoff = process.argv.includes("--chat-handoff"),
  task = "55555555-5555-4555-8555-555555555555";
const holds = new Set(),
  waiters = new Map();
let running = false,
  statusDelay = 0;
let automation = false,
  automationAllowed = true,
  liveCounter = 0;
const marker = (id) => `prefetch-${id}-v${versions.get(id)}`;
export async function handle(req, res, url, { get, json, emit }) {
  const p = url.pathname;
  if (p === "/__qa/chat-prefetch") {
    if (url.searchParams.has("reset")) {
      reads.length = 0;
      maxActive = active;
      liveCounter = 0;
      automationAllowed = true;
      holds.clear();
      for (const list of waiters.values()) for (const done of list) done();
      waiters.clear();
      for (const id of versions.keys()) versions.set(id, 1);
    }
    if (handoff) {
      if (url.searchParams.has("automation"))
        automation = url.searchParams.get("automation") === "1";
      if (url.searchParams.has("automationAllowed"))
        automationAllowed = url.searchParams.get("automationAllowed") === "1";
      if (url.searchParams.has("live")) {
        const id = url.searchParams.get("live");
        emit({
          type: "chat:message",
          payload: {
            chat_session_id: id,
            message_id: `live-${++liveCounter}`,
            role: "assistant",
            content: `native live body ${liveCounter}`,
            created_at: new Date().toISOString(),
          },
        });
      }
      if (url.searchParams.has("hold")) holds.add(url.searchParams.get("hold"));
      if (url.searchParams.has("release")) {
        const key = url.searchParams.get("release");
        holds.delete(key);
        for (const done of waiters.get(key) || []) done();
        waiters.delete(key);
      }
      if (url.searchParams.has("running"))
        running = url.searchParams.get("running") === "1";
      if (url.searchParams.has("statusDelay"))
        statusDelay = Number(url.searchParams.get("statusDelay"));
      if (url.searchParams.has("push"))
        emit({
          type: "task:message",
          payload: {
            task_id: task,
            seq: 9001,
            type: "text",
            content: "handoff live execution already received",
          },
        });
    }
    if (url.searchParams.has("delay"))
      delay = Number(url.searchParams.get("delay"));
    if (url.searchParams.has("bump")) {
      const id = url.searchParams.get("bump");
      versions.set(id, (versions.get(id) || 1) + 1);
      if (handoff) {
        const current = (await get("/__qa/navigation")).count;
        await get(`/__qa/navigation?count=${current + 1}`);
      }
      emit({
        type: groupIDs.includes(id) ? "group:changed" : "chat:message",
        payload: groupIDs.includes(id)
          ? { group_id: id }
          : { chat_session_id: id },
      });
    }
    json(res, {
      reads,
      active,
      maxActive,
      versions: Object.fromEntries(versions),
      directIDs,
      groupIDs,
    });
    return true;
  }
  if (handoff && p === "/api/chat/pending-tasks") {
    json(res, {
      tasks: running
        ? [{ task_id: task, chat_session_id: directIDs[1], status: "running" }]
        : [],
    });
    return true;
  }
  if (handoff && p === `/api/chat/sessions/${directIDs[1]}/pending-task`) {
    await new Promise((r) => setTimeout(r, statusDelay));
    if (!res.destroyed)
      json(
        res,
        running
          ? { task_id: task, status: "running", supports_queue: true }
          : { supports_queue: true },
      );
    return true;
  }
  if (handoff && p === `/api/tasks/${task}/messages` && statusDelay) {
    await new Promise((r) => setTimeout(r, statusDelay));
    if (!res.destroyed) json(res, []);
    return true;
  }
  if (p === "/api/chat/sessions" && req.method === "GET") {
    const sample = (await get("/api/chat/sessions?status=all"))[0];
    json(
      res,
      directIDs.map((id, i) => ({
        ...sample,
        id,
        title: `预加载私聊 ${i + 1}`,
        has_unread: true,
        unread_count: 1,
        updated_at: new Date(
          1794300000000 + versions.get(id) * 1000,
        ).toISOString(),
        last_message: {
          content: marker(id),
          role: "assistant",
          created_at: new Date(
            1794300000000 + versions.get(id) * 1000,
          ).toISOString(),
        },
      })),
    );
    return true;
  }
  if (p === "/app/groups" && req.method === "GET") {
    const sample = (await get("/app/groups"))[0];
    json(
      res,
      groupIDs.map((id, i) => ({
        ...sample,
        id,
        title: `预加载群聊 ${i + 1}`,
        revision: versions.get(id),
        unread_count: 1,
        last_message: {
          content: marker(id),
          created_at: new Date(
            1794300000000 + versions.get(id) * 1000,
          ).toISOString(),
        },
      })),
    );
    return true;
  }
  const direct = /^\/api\/chat\/sessions\/([^/]+)\/messages\/page$/.exec(p),
    group = /^\/app\/groups\/([^/]+)\/conversation$/.exec(p);
  const id = direct?.[1] || group?.[1];
  if (id && versions.has(id)) {
    const row = {
      id,
      path: req.url,
      method: req.method,
      started: Date.now(),
      version: versions.get(id),
      kind:
        url.searchParams.has("before_id") || url.searchParams.has("after")
          ? "gap"
          : "tail",
      finished: false,
    };
    reads.push(row);
    active++;
    maxActive = Math.max(active, maxActive);
    let closed = false;
    const close = () => {
      if (!closed) {
        closed = true;
        active--;
        row.ended = Date.now();
        row.finished = res.writableFinished;
      }
    };
    res.once("close", close);
    const heldKey = `${id}:${row.kind}`;
    if (handoff && holds.has(heldKey))
      await new Promise((resolve) => {
        const list = waiters.get(heldKey) || [];
        list.push(resolve);
        waiters.set(heldKey, list);
        res.once("close", resolve);
      });
    await new Promise((r) => setTimeout(r, delay));
    if (res.destroyed) return true;
    const result = await get(
      (direct
        ? `/api/chat/sessions/${S}/messages/page`
        : `/app/groups/${G}/conversation`) + url.search,
    );
    result.messages = result.messages.map((m) => ({
      ...m,
      ...(direct ? { chat_session_id: id } : {}),
      content: `${marker(id)} ${m.content}`,
    }));
    if (group && automation && result.messages.length) {
      result.messages.at(-1).automation = {
        id: "preview-auto",
        title: "预览自动化",
        run_id: "run",
        status: "completed",
      };
      result.messages.at(-1).content = "authorized automation preview body";
      result.automation_access = { "preview-auto": automationAllowed };
    }
    if (group && result.group)
      result.group = {
        ...result.group,
        id,
        title: `预加载群聊 ${groupIDs.indexOf(id) + 1}`,
      };
    if (
      handoff &&
      !automation &&
      row.kind === "tail" &&
      versions.get(id) > 1 &&
      result.messages.length
    ) {
      result.messages.at(-1).content =
        `${marker(id)} handoff new authoritative message ${versions.get(id)}`;
    }
    if (handoff && group && id === groupIDs[1] && running)
      result.turns = [
        {
          id: "handoff-turn",
          task_id: task,
          agent_id: "ee8f7474-7406-4178-b8bc-5085f62f9ec2",
          state: "running",
          content: "handoff-group-run",
          created_at: new Date().toISOString(),
        },
      ];
    json(res, result);
    return true;
  }
  if (req.method !== "GET" && (/\/read$/.test(p) || /\/send$/.test(p)))
    reads.push({ path: req.url, method: req.method, started: Date.now() });
  const cloneDirect = /^\/api\/chat\/sessions\/([^/]+)(\/.*)$/.exec(p);
  if (
    cloneDirect &&
    directIDs.includes(cloneDirect[1]) &&
    cloneDirect[1] !== S &&
    req.method === "GET"
  ) {
    json(
      res,
      await get(`/api/chat/sessions/${S}${cloneDirect[2]}${url.search}`),
    );
    return true;
  }
  return false;
}
