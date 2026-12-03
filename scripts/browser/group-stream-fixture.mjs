// Synthetic HTTP/native frames only; no production account or task execution.
const group = "44444444-4444-4444-8444-444444444444",
  agent = "ee8f7474-7406-4178-b8bc-5085f62f9ec2";
const turnID = "abababab-abab-4bab-8bab-abababababab",
  task = "acacacac-acac-4cac-8cac-acacacacacac";
let publish = () => {},
  state = "idle",
  message = null,
  rows = [],
  delay = 800,
  logStatus = 200,
  historyDelay = 800;
const reads = [],
  posts = [];
const row = (seq, content) => ({
  task_id: task,
  seq,
  type: "text",
  content,
  created_at: new Date(1793930400000 + seq * 1000).toISOString(),
});
const all = [
  row(0, "First chunk. "),
  row(1, "Second chunk. "),
  row(2, "Third chunk."),
];
const turn = () => ({
  id: turnID,
  user_entry: message?.id,
  agent_id: agent,
  state,
  ...(!["idle", "saving", "queued"].includes(state)
    ? { task_id: task, session_id: "33333333-3333-4333-8333-333333333333" }
    : {}),
});
const notify = () =>
  publish({ type: "chat:group_updated", payload: { group_id: group } });
const json = (res, value, status = 200) => {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(value));
};
export async function handle(req, res, url, send) {
  publish = send;
  const p = url.pathname;
  if (p === "/__qa/group-stream") {
    const action = url.searchParams.get("action");
    if (url.searchParams.has("logDelay"))
      delay = Number(url.searchParams.get("logDelay"));
    if (url.searchParams.has("logStatus"))
      logStatus = Number(url.searchParams.get("logStatus"));
    if (url.searchParams.has("historyDelay"))
      historyDelay = Number(url.searchParams.get("historyDelay"));
    if (action === "dispatch") {
      state = "dispatched";
      notify();
    }
    if (action === "run") {
      state = "running";
      notify();
    }
    if (action === "first") {
      rows = all.slice(0, 1);
    }
    if (action === "burst") {
      for (const entry of all)
        publish({ type: "task:message", payload: entry });
    }
    if (action === "finish") {
      rows = all;
      state = "completed";
      publish({ type: "task:completed", payload: { task_id: task } });
      notify();
    }
    json(res, { state, reads, posts });
    return true;
  }
  if (p === `/app/groups/${group}/messages` && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    posts.push(data.client_id);
    state = "queued";
    message = {
      id: "adadadad-adad-4dad-8dad-adadadadadad",
      seq: 1,
      role: "user",
      speaker: "User",
      content: data.content,
      agent_id: agent,
      turn_id: turnID,
      topic_id: "adadadad-adad-4dad-8dad-adadadadadad",
      created_at: new Date().toISOString(),
    };
    json(res, { turn_id: turnID, message }, 202);
    return true;
  }
  if (p === `/app/groups/${group}/conversation`) {
    const snapshot = {
      backend: "issue",
      issue_id: "stream-fixture-record",
      identifier: "QA-STREAM",
      phase: "ready",
      messages: message
        ? [
            message,
            ...(state === "completed"
              ? [
                  {
                    id: "aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeae",
                    seq: 2,
                    role: "assistant",
                    speaker: "Mika",
                    agent_id: agent,
                    task_id: task,
                    turn_id: turnID,
                    content: all.map((r) => r.content).join(""),
                    created_at: new Date().toISOString(),
                  },
                ]
              : []),
          ]
        : [],
      turns: message ? [turn()] : [],
      has_more: false,
      latest_seq: state === "completed" ? 2 : message ? 1 : 0,
    };
    reads.push({ kind: "history", state, at: Date.now() });
    if (message) await new Promise((r) => setTimeout(r, historyDelay));
    json(res, snapshot);
    return true;
  }
  if (p === `/api/tasks/${task}/messages`) {
    const read = {
      kind: "logs",
      state,
      at: Date.now(),
      complete: false,
      aborted: false,
    };
    reads.push(read);
    const since = Number(url.searchParams.get("since") ?? -1);
    let timer = setTimeout(() => {
      read.complete = true;
      read.status = logStatus;
      json(
        res,
        logStatus === 200
          ? rows.filter((r) => r.seq > since)
          : { error: "temporary log failure" },
        logStatus,
      );
    }, delay);
    res.on("close", () => {
      clearTimeout(timer);
      read.aborted = !res.writableFinished;
    });
    return true;
  }
  return false;
}
