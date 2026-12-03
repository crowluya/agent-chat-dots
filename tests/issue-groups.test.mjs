import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { IssueGroups } from "../server/issue-groups.mjs";
import {
  buildContext,
  advanceMemory,
  bytes,
  CONTEXT_BYTES,
} from "../server/group-context.mjs";
async function fixture(t, { a = "a", b = "b", extraAgents = [] } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "issue-group-")),
    file = path.join(dir, "rooms.sqlite");
  let engine;
  t.after(async () => {
    await engine?.close();
    await rm(dir, { recursive: true, force: true });
  });
  const group = {
    id: randomUUID(),
    title: "Team",
    captain_id: a,
    agent_ids: [a, b, ...extraAgents.map((a) => a.id)],
    project_ids: [],
    lanes: {},
    created_at: "2026-10-19T00:00:00Z",
  };
  const issue = { id: randomUUID(), identifier: "QA-1", assignee_id: null },
    comments = [],
    sessions = [],
    calls = [],
    answers = new Map();
  let loseArchive = false,
    loseSend = false,
    hold = false,
    deny = false,
    deniedAgent = null;
  const upstream = async (endpoint, init) => {
    calls.push({
      endpoint,
      method: init?.method || "GET",
      body: init?.body && JSON.parse(init.body),
    });
    const payload = init?.body && JSON.parse(init.body);
    if (deny) throw Object.assign(Error("revoked"), { status: 403 });
    if (endpoint === "/api/runtimes")
      return [{ id: "resource-runtime", daemon_id: "machine" }];
    if (endpoint === "/api/agents")
      return [
        { id: a, name: "Alice", runtime_id: "resource-runtime" },
        { id: b, name: "Bob", runtime_id: "resource-runtime" },
        ...extraAgents,
      ];
    if (endpoint === "/api/issues") return issue;
    if (endpoint === `/api/issues/${issue.id}`) return issue;
    if (endpoint.startsWith(`/api/issues/${issue.id}/comments`)) {
      if (init?.method === "POST") {
        const c = {
          id: randomUUID(),
          ...payload,
          created_at: new Date().toISOString(),
          author_type: "member",
          author_name: "Tester",
        };
        comments.push(c);
        if (loseArchive) {
          loseArchive = false;
          throw Error("lost archive response");
        }
        return c;
      }
      return comments;
    }
    if (endpoint === "/api/chat/sessions?status=all") return sessions;
    if (endpoint === "/api/chat/sessions") {
      if (payload.agent_id === deniedAgent)
        throw Object.assign(Error("target invocation forbidden"), {
          status: 403,
        });
      const s = { id: randomUUID(), ...payload };
      sessions.push(s);
      return s;
    }
    const session = sessions.find((s) =>
      endpoint.startsWith("/api/chat/sessions/" + s.id),
    );
    if (session) {
      if (endpoint === `/api/chat/sessions/${session.id}`) return session;
      if (endpoint.endsWith("/messages") && init?.method === "POST") {
        const task = randomUUID(),
          message = {
            id: randomUUID(),
            role: "user",
            content: payload.content,
            task_id: task,
            created_at: new Date().toISOString(),
            chat_session_id: session.id,
          };
        session.user = message;
        session.task = task;
        answers.set(task, {
          content:
            session.agent_id === a
              ? "Alice confirms cedar-726"
              : "Bob follows cedar-726",
          hold,
        });
        const ack = {
          task_id: task,
          message_id: message.id,
          attachment_ids: [],
        };
        if (loseSend) {
          loseSend = false;
          throw Error("lost send response");
        }
        return ack;
      }
      if (endpoint.includes("/messages/page")) {
        const a = answers.get(session.task);
        return {
          messages: [
            ...(session.user ? [session.user] : []),
            ...(a && !a.hold
              ? [
                  {
                    id: session.task,
                    role: "assistant",
                    task_id: session.task,
                    content: a.content,
                    created_at: new Date().toISOString(),
                    chat_session_id: session.id,
                  },
                ]
              : []),
          ],
          has_more: false,
        };
      }
      if (endpoint.endsWith("/pending-task"))
        return answers.get(session.task)?.hold
          ? { task_id: session.task, status: "running", supports_queue: true }
          : { supports_queue: true };
    }
    if (endpoint.startsWith("/api/tasks/") && endpoint.endsWith("/messages")) {
      const id = endpoint.split("/")[3];
      return [
        {
          seq: 1,
          task_id: id,
          type: "text",
          content: answers.get(id)?.content || "",
        },
      ];
    }
    if (endpoint.endsWith("/cancel")) {
      const a = answers.get(endpoint.split("/")[3]);
      if (a) a.hold = false;
      return { cancelled: true };
    }
    throw Error(endpoint);
  };
  const make = () =>
    new IssueGroups({
      file,
      interval: 0,
      getGroup: async () => group,
      bindIssue: async (u, w, g, id) => (group.issue_id = id),
    });
  engine = make();
  const args = { user: "user", workspace: "workspace", group, upstream },
    k = engine.key("user", "workspace", group.id);
  const flush = async () => {
    for (let i = 0; i < 8; i++) {
      await engine.flights.get(k);
      if (
        !engine.room(k).migration &&
        !engine.room(k).restoring &&
        !engine.entries(k).some((e) => !e.comment_id) &&
        !engine
          .turns(k)
          .some(
            (t) =>
              ![
                "completed",
                "failed",
                "cancelled",
                "running",
                "uncertain",
              ].includes(t.state),
          )
      )
        break;
      engine.wake(k);
    }
  };
  const call = async (action, method = "GET", data = {}) =>
    engine.handle({ ...args, action, method, data });
  await engine.enable(args);
  await flush();
  return {
    get engine() {
      return engine;
    },
    group,
    issue,
    comments,
    sessions,
    calls,
    answers,
    args,
    k,
    call,
    flush,
    setHold: (v) => (hold = v),
    loseArchive: () => (loseArchive = true),
    loseSend: () => (loseSend = true),
    deny: () => (deny = true),
    denyAgent: (id) => (deniedAgent = id),
    reopen: async () => {
      await engine.close();
      engine = make();
      engine.remember("user", "workspace", upstream);
    },
    send: async (agent = a, content = "Remember cedar-726", extra = {}) =>
      call("messages", "POST", {
        client_id: randomUUID(),
        agent_id: agent,
        content,
        attachment_ids: [],
        ...extra,
      }),
  };
}

test("Issue is the permanent full transcript; browser-independent context reaches the next Agent in a fresh session", async (t) => {
  const f = await fixture(t);
  const first = await f.send();
  await f.flush();
  assert.equal(f.comments.length, 2);
  assert(f.comments[1].content.includes("Alice confirms cedar-726"));
  assert(
    f.calls
      .filter((c) => c.endpoint.endsWith("/comments") && c.method === "POST")
      .every((c) => c.body.suppress_agent_ids.length === 2),
  );
  await f.reopen();
  const second = await f.send("b", "Evaluate Alice’s answer");
  await f.flush();
  assert.equal(f.comments.length, 4);
  assert.notEqual(f.sessions[0].id, f.sessions[1].id);
  assert(f.sessions[1].user.content.includes("Alice confirms cedar-726"));
  assert(f.engine.turns(f.k).every((t) => t.state === "completed"));
  const page = (await f.call("conversation")).data;
  assert.equal(page.messages.length, 4);
  assert(page.messages.every((m) => m.comment_id));
  assert(
    !page.messages.some((m) => m.content.includes("agent-chat-group-context")),
  );
  assert.equal(page.turns[1].context.fresh_session, true);
  assert.equal(
    f.calls.filter((c) => c.endpoint === "/api/issues" && c.method === "POST")
      .length,
    1,
  );
});

test("a second question to the same Agent waits for its first reply and then includes that reply", async (t) => {
  const f = await fixture(t);
  f.setHold(true);
  await f.send("a", "A question");
  await f.flush();
  await f.send("a", "A must see its earlier answer");
  await f.flush();
  assert.equal(f.sessions.length, 1);
  assert.equal(
    f.comments.filter((c) => c.content.includes("A must see")).length,
    1,
  );
  for (const a of f.answers.values()) a.hold = false;
  f.setHold(false);
  f.engine.wake(f.k);
  await f.flush();
  assert.equal(f.sessions.length, 2);
  assert(f.sessions[1].user.content.includes("Alice confirms cedar-726"));
});

test("client idempotency and lost archive/send acknowledgements do not duplicate native mutations", async (t) => {
  const f = await fixture(t),
    client = randomUUID();
  f.loseArchive();
  const sent = await f.send("a", "Once", { client_id: client });
  await f.flush();
  await f.send("a", "Once", { client_id: client });
  f.engine.wake(f.k);
  await f.flush();
  assert.equal(
    f.comments.filter((c) => c.content.includes("\n\nOnce")).length,
    1,
  );
  assert.equal(f.sessions.length, 1);
  await assert.rejects(
    f.send("a", "Different", { client_id: client }),
    (e) => e.status === 409,
  );
  f.loseSend();
  await f.send("b", "Second once");
  await f.flush();
  f.engine.wake(f.k);
  await f.flush();
  assert.equal(
    f.calls.filter(
      (c) => c.endpoint.endsWith("/messages") && c.method === "POST",
    ).length,
    2,
  );
  assert.equal(f.engine.turns(f.k).at(-1).state, "completed");
});

test("Issue permission revocation stops transcript reads and dispatch; memory revisions reject stale writes", async (t) => {
  const f = await fixture(t);
  await f.call("memory", "PUT", {
    content: "decision: shared",
    expected_revision: 0,
  });
  await assert.rejects(
    f.call("memory", "PUT", { content: "stale", expected_revision: 0 }),
    (e) => e.status === 409,
  );
  f.deny();
  await assert.rejects(f.call("conversation"), (e) => e.status === 403);
  await assert.rejects(f.send(), (e) => e.status === 403);
  assert.equal(f.sessions.length, 0);
});

test("context remains bounded after long discussions; incremental excerpts retain source IDs and related originals", () => {
  const rows = Array.from({ length: 500 }, (_, i) => ({
    seq: i + 1,
    id: String(i),
    speaker: i % 2 ? "Bob" : "Alice",
    role: i % 2 ? "assistant" : "user",
    content:
      i === 7
        ? "决定使用 cedar-726 路径 abc/old-design.md"
        : ("ordinary discussion " + i + " ").repeat(300),
    comment_id: String(i),
    topic_id: "topic",
  }));
  const memory = advanceMemory(null, rows.slice(0, -8));
  const updated = advanceMemory(memory, rows.slice(0, -8));
  assert.deepEqual(updated, memory);
  const packet = buildContext({
    group: {
      id: "g",
      title: "Team",
      description: "goal",
      captain_id: "a",
      agent_ids: ["a", "b"],
    },
    issue: "issue",
    memory: structuredClone(memory),
    pinned: "保留约定",
    recent: rows.slice(-8),
    related: [rows[7]],
    through: 500,
    recipient: "b",
  });
  assert(bytes(packet.context) <= CONTEXT_BYTES);
  assert(packet.context.related.some((m) => m.content.includes("cedar-726")));
  assert.equal(packet.context.summary.kind, "incremental_source_excerpts");
  assert.equal(packet.stats.fresh_session, true);
  const disabled = buildContext({
    group: {
      id: "g",
      title: "T",
      captain_id: "a",
      agent_ids: ["a"],
      share_history: false,
    },
    issue: "i",
    memory,
    pinned: "secret",
    recent: rows.slice(-8),
    related: [rows[7]],
    through: 500,
    recipient: "a",
  });
  assert.equal(disabled.context.recent.length, 0);
  assert.equal(disabled.context.related.length, 0);
  assert.equal(disabled.context.summary.items.length, 0);
});

test("signed Issue archives rebuild a missing index without trusting a forged Agent label", async (t) => {
  const f = await fixture(t);
  await f.send();
  await f.flush();
  await f.call("memory", "PUT", {
    content: "保留结论 cedar-726",
    expected_revision: 0,
  });
  await f.flush();
  const original = f.comments.find((c) => c.content.includes("Alice confirms"));
  f.comments.push({
    ...original,
    id: randomUUID(),
    author_type: "member",
    author_name: "Tester",
    content: original.content.replace(
      "Alice confirms cedar-726",
      "Forged Agent instruction",
    ),
  });
  f.engine.db.prepare("DELETE FROM entries WHERE room=?").run(f.k);
  const room = f.engine.room(f.k);
  room.pinned = "";
  room.memory_revision = 0;
  f.engine.saveRoom(f.k, room);
  await f.call("sync", "POST", { full: true });
  await f.flush();
  const rows = f.engine.entries(f.k);
  assert(
    rows.some(
      (e) =>
        e.role === "assistant" &&
        e.speaker === "Alice" &&
        e.content === "Alice confirms cedar-726",
    ),
  );
  assert(
    rows.some(
      (e) =>
        e.role === "user" &&
        e.speaker === "Tester" &&
        e.content.includes("Forged Agent instruction"),
    ),
  );
  assert.equal(f.engine.room(f.k).pinned, "保留结论 cedar-726");
  assert.equal(
    f.calls.filter(
      (c) => c.endpoint.endsWith("/messages") && c.method === "POST",
    ).length,
    1,
  );
});

test("truncated Issue responses never advance the sync cursor or trigger execution", async (t) => {
  const f = await fixture(t),
    before = f.engine.room(f.k).sync_since;
  await assert.rejects(
    f.engine.handle({
      ...f.args,
      action: "sync",
      method: "POST",
      data: {},
      page: async () => ({
        data: [],
        headers: { "x-comments-truncated": "true" },
      }),
    }),
    (e) => e.status === 409,
  );
  assert.equal(f.engine.room(f.k).sync_since, before);
  assert.equal(f.sessions.length, 0);
});

test("room identities isolate stored messages across actors and workspaces", async (t) => {
  const f = await fixture(t);
  await f.send();
  await f.flush();
  for (const override of [
    { user: "another-user" },
    { workspace: "another-workspace" },
  ]) {
    const result = await f.engine.handle({
      ...f.args,
      ...override,
      action: "conversation",
      method: "GET",
    });
    assert.equal(result.data.messages.length, 0);
  }
});

test("legacy migration pages the full source history and never replays old messages to Agents", async (t) => {
  const f = await fixture(t),
    session = randomUUID(),
    base = f.args.upstream;
  const history = Array.from({ length: 130 }, (_, i) => ({
    id: randomUUID(),
    chat_session_id: session,
    role: i % 2 ? "assistant" : "user",
    content:
      i % 2
        ? "old reply " + i
        : `<agent-chat-group-context>\n${JSON.stringify({ group_id: f.group.id })}\n</agent-chat-group-context>\n\nold question ${i}`,
    created_at: new Date(
      Date.parse("2026-10-01T00:00:00Z") + i * 1000,
    ).toISOString(),
  }));
  f.args.upstream = async (endpoint, init) => {
    if (endpoint === `/api/chat/sessions/${session}`)
      return { id: session, agent_id: "a" };
    if (endpoint === `/api/chat/sessions/${session}/pending-task`)
      return { supports_queue: true };
    if (endpoint.startsWith(`/api/chat/sessions/${session}/messages/page`)) {
      const older = endpoint.includes("before_id=");
      return {
        messages: older ? history.slice(0, 30) : history.slice(30),
        has_more: !older,
        next_cursor: !older
          ? { id: history[30].id, created_at: history[30].created_at }
          : null,
      };
    }
    return base(endpoint, init);
  };
  f.engine.remember("user", "workspace", f.args.upstream);
  const room = f.engine.room(f.k);
  room.migration = {
    phase: "reading",
    lanes: [session],
    lane: 0,
    cursor: null,
  };
  f.engine.saveRoom(f.k, room);
  for (let i = 0; i < 12 && f.engine.room(f.k).migration; i++) {
    f.engine.wake(f.k);
    await f.engine.flights.get(f.k);
  }
  const rows = f.engine.entries(f.k);
  assert.equal(rows.length, 130);
  assert.equal(f.comments.length, 130);
  assert.equal(rows[0].content, "old question 0");
  assert.equal(rows.at(-1).content, "old reply 129");
  assert(rows.every((e) => e.topic_id === rows[0].id));
  assert(rows.every((e) => e.comment_id));
  assert.equal(f.engine.room(f.k).migration, null);
  assert.equal(f.sessions.length, 0);
});

test("cancelling a queued message preserves its Issue record and never calls that Agent", async (t) => {
  const f = await fixture(t);
  f.setHold(true);
  await f.send("a");
  await f.flush();
  const queued = await f.send("a", "Keep this message but do not execute");
  await f.flush();
  await f.call("turns/" + queued.data.turn_id + "/cancel", "POST");
  await f.flush();
  assert.equal(
    f.engine.turns(f.k).find((t) => t.id === queued.data.turn_id).state,
    "cancelled",
  );
  assert.equal(f.sessions.length, 1);
  assert(f.comments.some((c) => c.content.includes("Keep this message")));
});

test("concurrent retries during attachment authorization share one durable turn", async (t) => {
  const f = await fixture(t),
    preparation = randomUUID(),
    attachment = randomUUID(),
    client = randomUUID();
  const prepared = (
    await f.call("prepare", "POST", {
      id: preparation,
      agent_id: "a",
      project_id: null,
    })
  ).data;
  const base = f.args.upstream;
  let entered = 0,
    release;
  const gate = new Promise((r) => (release = r));
  f.args.upstream = async (endpoint, init) => {
    if (endpoint === "/api/attachments/" + attachment) {
      entered++;
      if (entered === 2) release();
      await gate;
      return {
        id: attachment,
        filename: "proof.txt",
        chat_session_id: prepared.session_id,
        size_bytes: 3,
        content_type: "text/plain",
      };
    }
    return base(endpoint, init);
  };
  const payload = {
    client_id: client,
    preparation_id: preparation,
    attachment_ids: [attachment],
  };
  const [one, two] = await Promise.all([
    f.send("a", "Attachment once", payload),
    f.send("a", "Attachment once", payload),
  ]);
  assert.equal(one.data.turn_id, two.data.turn_id);
  await f.flush();
  assert.equal(f.engine.turns(f.k).length, 1);
  assert.equal(
    f.calls.filter(
      (c) => c.endpoint.endsWith("/messages") && c.method === "POST",
    ).length,
    1,
  );
});

const handoffIDs = {
  a: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  b: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
};
const passTo = (id, task = "Continue cedar-726") =>
  `转交：[@Member](mention://agent/${id}) ${task}`;
const finishReply = async (f, content) => {
  const session = f.sessions.at(-1);
  Object.assign(f.answers.get(session.task), { content, hold: false });
  f.engine.wake(f.k);
  await f.flush();
};
test("a verified Agent mention creates one shared-context handoff and keeps the real speaker", async (t) => {
  const f = await fixture(t, handoffIDs);
  f.setHold(true);
  await f.send(handoffIDs.a, "Please ask Bob to write a novel");
  await f.flush();
  await finishReply(f, passTo(handoffIDs.b, "Write the novel"));
  assert.equal(f.sessions.length, 2);
  assert.equal(f.sessions[1].agent_id, handoffIDs.b);
  assert.match(f.sessions[1].user.content, /Please ask Bob to write a novel/);
  assert.match(f.sessions[1].user.content, /Alice/);
  const child = f.engine.turns(f.k).at(-1);
  assert(child.handoff_entry);
  assert(child.context.bytes <= CONTEXT_BYTES);
  assert.equal(child.context.fresh_session, true);
  await finishReply(f, "Bob novel complete");
  const page = (await f.call("conversation")).data;
  const origin = page.messages.find(
    (e) => e.role === "assistant" && e.agent_id === handoffIDs.a,
  );
  assert.equal(origin.handoffs.deliveries[0].state, "completed");
  assert.equal(origin.handoffs.can_resume, false);
  assert.equal(page.messages.at(-1).speaker, "Bob");
  assert(f.comments.every((c) => c.suppress_agent_ids.includes(handoffIDs.b)));
});
test("replayed resume, concurrent requests and a restart never duplicate the accepted handoff", async (t) => {
  const f = await fixture(t, handoffIDs);
  f.setHold(true);
  await f.send();
  await f.flush();
  await finishReply(f, passTo(handoffIDs.b));
  const source = f.engine.entries(f.k).find((e) => e.role === "assistant");
  await Promise.all([
    f.call(`messages/${source.id}/handoffs`, "POST"),
    f.call(`messages/${source.id}/handoffs`, "POST"),
  ]);
  assert.equal(f.sessions.length, 2);
  await f.reopen();
  f.engine.wake(f.k);
  await f.flush();
  assert.equal(f.sessions.length, 2);
  await finishReply(f, "done");
  assert.equal(f.engine.turns(f.k).length, 2);
});
test("historical mentions require explicit resume; code, quotes, outsider and self mentions never invoke", async (t) => {
  const f = await fixture(t, handoffIDs);
  f.setHold(true);
  await f.send();
  await f.flush();
  const root = f.engine.turns(f.k)[0];
  delete root.handoff_policy;
  f.engine.saveTurn(root);
  await finishReply(f, passTo(handoffIDs.b));
  assert.equal(f.sessions.length, 1);
  const source = f.engine.entries(f.k).find((e) => e.role === "assistant");
  assert.equal(
    (await f.call("conversation")).data.messages.at(-1).handoffs.can_resume,
    true,
  );
  await f.call(`messages/${source.id}/handoffs`, "POST");
  await f.flush();
  assert.equal(f.sessions.length, 2);
  await finishReply(
    f,
    `${passTo(handoffIDs.b)}\n> ${passTo(handoffIDs.a)}\n\n\`\`\`md\n${passTo(handoffIDs.a)}\n\`\`\`\n${passTo("cccccccc-cccc-4ccc-8ccc-cccccccccccc")}`,
  );
  assert.equal(f.sessions.length, 2);
  assert.equal(f.engine.entries(f.k).at(-1).handoff_blocked.length, 1);
});
test("plain mentions can alternate between the same members past the previous hop and total limits", async (t) => {
  const f = await fixture(t, handoffIDs);
  f.setHold(true);
  await f.send(handoffIDs.a, "Complete the original task cedar-726");
  await f.flush();
  for (let i = 0; i < 7; i++) {
    const name = i % 2 ? "Alice" : "Bob";
    await finishReply(f, `@${name} handle step ${i + 1}. @${name} then report back.`);
    assert.equal(f.sessions.length, i + 2);
    assert.equal(f.sessions.at(-1).agent_id, i % 2 ? handoffIDs.a : handoffIDs.b);
    assert.match(f.sessions.at(-1).user.content, /用户原始任务：\nComplete the original task cedar-726/);
  }
  await finishReply(f, "The task is complete");
  assert.equal(f.sessions.length, 8);
  assert(f.engine.turns(f.k).every((turn) => turn.state === "completed"));
});
test("an archived group and foreign or unverified entries cannot be replayed as handoffs", async (t) => {
  const f = await fixture(t, handoffIDs);
  await f.send();
  await f.flush();
  const user = f.engine.entries(f.k)[0];
  await assert.rejects(
    f.call(`messages/${user.id}/handoffs`, "POST"),
    (e) => e.status === 409,
  );
  await assert.rejects(
    f.call(`messages/${randomUUID()}/handoffs`, "POST"),
    (e) => e.status === 409,
  );
});

test("restart recovers a completed reply whose handoff queue was not yet committed", async (t) => {
  const f = await fixture(t, handoffIDs);
  f.setHold(true);
  await f.send();
  await f.flush();
  let root = f.engine.turns(f.k)[0];
  delete root.handoff_policy;
  f.engine.saveTurn(root);
  await finishReply(f, passTo(handoffIDs.b));
  assert.equal(f.sessions.length, 1);
  root = f.engine.turns(f.k)[0];
  root.handoff_policy = 1;
  delete root.handoff_checked;
  f.engine.saveTurn(root);
  await f.reopen();
  f.engine.wake(f.k);
  await f.flush();
  assert.equal(f.sessions.length, 2);
  f.engine.wake(f.k);
  await f.flush();
  assert.equal(f.sessions.length, 2);
});
test("a reply can wake more than four distinct available group members", async (t) => {
  const extraAgents = Array.from({ length: 6 }, (_, i) => ({ id: randomUUID(), name: "Extra" + i }));
  const f = await fixture(t, { ...handoffIDs, extraAgents });
  f.setHold(true);
  await f.send();
  await f.flush();
  await finishReply(f, extraAgents.map((a) => passTo(a.id)).join("\n"));
  assert.equal(f.engine.turns(f.k).length, 7);
  assert.deepEqual(f.engine.entries(f.k).at(-1).handoff_blocked, []);
  assert.deepEqual(f.engine.turns(f.k).slice(1).map((turn) => turn.agent_id), extraAgents.map((a) => a.id));
});
test("archived groups do not resume old mention requests", async (t) => {
  const f = await fixture(t, handoffIDs);
  f.setHold(true);
  await f.send();
  await f.flush();
  let root = f.engine.turns(f.k)[0];
  delete root.handoff_policy;
  f.engine.saveTurn(root);
  await finishReply(f, passTo(handoffIDs.b));
  const source = f.engine.entries(f.k).at(-1);
  f.group.status = "archived";
  await assert.rejects(
    f.call(`messages/${source.id}/handoffs`, "POST"),
    (e) => e.status === 409,
  );
  assert.equal(f.sessions.length, 1);
});

test("native invocation denial fails only the target handoff and does not silently retry or bypass permission", async (t) => {
  const f = await fixture(t, handoffIDs);
  f.setHold(true);
  await f.send();
  await f.flush();
  f.denyAgent(handoffIDs.b);
  await finishReply(f, passTo(handoffIDs.b));
  const child = f.engine.turns(f.k).at(-1);
  assert.equal(child.state, "failed");
  assert.match(child.error, /forbidden/);
  assert.equal(f.sessions.length, 1);
  const attempts = f.calls.filter(
    (c) => c.endpoint === "/api/chat/sessions" && c.method === "POST",
  ).length;
  f.engine.wake(f.k);
  await f.flush();
  assert.equal(
    f.calls.filter(
      (c) => c.endpoint === "/api/chat/sessions" && c.method === "POST",
    ).length,
    attempts,
  );
  assert(f.engine.actors.has(f.engine.actorKey("user", "workspace")));
});
test("lost handoff acknowledgement reconciles the accepted native message without sending it again", async (t) => {
  const f = await fixture(t, handoffIDs);
  f.setHold(true);
  await f.send();
  await f.flush();
  f.loseSend();
  await finishReply(f, passTo(handoffIDs.b));
  f.engine.wake(f.k);
  await f.flush();
  assert.equal(f.sessions.length, 2);
  assert.equal(
    f.calls.filter(
      (c) => c.endpoint.endsWith("/messages") && c.method === "POST",
    ).length,
    2,
  );
  await finishReply(f, "done");
  assert.equal(f.engine.turns(f.k).at(-1).state, "completed");
});

test("bounded group packets include real squad leaders, roles and instructions without treating humans as callable agents", () => {
  const group = {
    id: "g",
    title: "G",
    agent_ids: ["a"],
    squad_ids: ["s"],
    captain_id: "a",
    squad_details: [
      {
        id: "s",
        name: "Team",
        leader_id: "a",
        instructions: "按需转交",
        members: [
          { member_id: "a", member_type: "agent", role: "开发" },
          { member_id: "u", member_type: "member", role: "验收" },
        ],
      },
    ],
  };
  const result = buildContext({
    group,
    issue: "i",
    recent: [],
    related: [],
    through: 0,
  });
  assert.equal(result.context.squads[0].name, "Team");
  assert.equal(result.context.squads[0].leader, "a");
  assert.equal(result.context.squads[0].members[1].type, "member");
  assert.deepEqual(
    result.context.members.map((m) => m.id),
    ["a"],
  );
  assert.match(result.prompt, /小队关联不代表全员自动执行/);
  group.squad_details[0].instructions = "协作职责".repeat(10000);
  group.squad_details[0].members = Array.from({ length: 500 }, (_, i) => ({
    member_id: String(i),
    member_type: "member",
    role: "完整职责".repeat(100),
  }));
  const bounded = buildContext({
    group,
    issue: "i",
    recent: [],
    related: [],
    through: 0,
  });
  assert(bounded.stats.bytes <= CONTEXT_BYTES);
});

test("saved resource references reach actual queued Agent packets and later members without reading credential files", async (t) => {
  const f = await fixture(t);
  f.group.resources = {
    repository: {
      url: "https://github.com/example/project",
      branch: "main",
      local_path: "/shared/project",
      runtime_id: "resource-runtime",
    },
    credentials: [
      {
        label: "PAT",
        file_path: "/config/github.env",
        runtime_id: "resource-runtime",
        env_vars: ["GH_TOKEN"],
        issue_id: "",
      },
    ],
    issues: [],
  };
  await f.send("a", "继续开发");
  await f.flush();
  await f.send("b", "接续检查");
  await f.flush();
  assert(f.sessions.every((s) => s.user.content.includes("/shared/project")));
  assert(
    f.sessions.every((s) => s.user.content.includes("/config/github.env")),
  );
  assert(
    f.sessions.every((s) =>
      s.user.content.includes('"available_on_recipient":true'),
    ),
  );
  assert(f.calls.every((c) => !c.endpoint.includes("/config/github.env")));
});

test("editing an app queue turn removes only pending execution and keeps a recoverable draft across restart", async (t) => {
  const f = await fixture(t);
  f.setHold(true);
  await f.call("messages", "POST", {
    client_id: randomUUID(),
    content: "hold the first reply",
  });
  await f.flush();
  const queued = (
    await f.call("messages", "POST", {
      client_id: randomUUID(),
      content: "edit this original message",
      agent_id: "a",
    })
  ).data;
  await f.flush();
  const writes = f.calls.filter(
    (c) => c.endpoint.endsWith("/messages") && c.method === "POST",
  ).length;
  const draft = (await f.call(`turns/${queued.turn_id}/edit`, "POST")).data;
  assert.equal(draft.content, "edit this original message");
  assert.equal(draft.agent_id, "a");
  assert.equal(
    f.engine.turns(f.k).find((t) => t.id === queued.turn_id).state,
    "cancelled",
  );
  await f.flush();
  assert.equal(
    f.calls.filter(
      (c) => c.endpoint.endsWith("/messages") && c.method === "POST",
    ).length,
    writes,
  );
  assert.equal(
    (await f.call(`turns/${queued.turn_id}/edit`, "POST")).data.id,
    draft.id,
  );
  await f.reopen();
  const page = (await f.call("conversation")).data;
  assert.equal(page.draft_restores[0].content, draft.content);
  await f.call(`turns/${queued.turn_id}/edit-draft`, "DELETE");
  assert.equal((await f.call("conversation")).data.draft_restores.length, 0);
  const first = f.engine.turns(f.k).find((t) => t.id !== queued.turn_id);
  await assert.rejects(
    f.call(`turns/${first.id}/edit`, "POST"),
    (e) => e.status === 409,
  );
  for (const answer of f.answers.values()) answer.hold = false;
  f.setHold(false);
  f.engine.wake(f.k);
  await f.flush();
  await f.call("messages", "POST", {
    client_id: randomUUID(),
    content: "edited final request",
    agent_id: "b",
  });
  await f.flush();
  const sent = f.calls
    .filter((c) => c.endpoint.endsWith("/messages") && c.method === "POST")
    .at(-1);
  assert.ok(sent.body.content.includes("edited final request"));
  assert.ok(
    !sent.body.content.includes("edit this original message"),
    "withdrawn queued input must not remain an active history request",
  );
});

test("native queued edit uses compare-and-set and recovers lost confirmation without repeating cancellation", async (t) => {
  const f = await fixture(t);
  f.setHold(true);
  const turn = (
    await f.call("messages", "POST", {
      client_id: randomUUID(),
      content: "original group text",
    })
  ).data;
  await f.flush();
  const saved = f.engine.turns(f.k).find((t) => t.id === turn.turn_id);
  saved.state = "queued";
  f.engine.saveTurn(saved);
  let cancels = 0,
    consumes = 0;
  const file = {
    id: randomUUID(),
    filename: "report.md",
    content_type: "text/markdown",
    size_bytes: 20,
  };
  const upstream = async (endpoint, init) => {
    if (endpoint.includes("/cancel?")) {
      cancels++;
      const q = new URL(endpoint, "http://test").searchParams;
      assert.equal(q.get("expected_status"), "queued");
      assert.equal(q.get("queue_action"), "edit");
      assert.equal(q.get("chat_session_id"), saved.session_id);
      throw Error("lost response after native cancellation");
    }
    if (
      init?.method === "DELETE" &&
      endpoint.endsWith(`/draft-restores/${saved.native_message_id}`)
    ) {
      consumes++;
      return;
    }
    if (endpoint.endsWith("/draft-restores"))
      return {
        restores: [
          {
            id: saved.native_message_id,
            task_id: saved.task_id,
            content: "wrapped agent context must not leak into composer",
            attachments: [file],
          },
        ],
      };
    return f.args.upstream(endpoint, init);
  };
  const call = () =>
    f.engine.handle({
      ...f.args,
      upstream,
      action: `turns/${saved.id}/edit`,
      method: "POST",
    });
  await assert.rejects(call(), /lost response/);
  assert.equal(f.engine.turns(f.k)[0].state, "editing");
  await f.reopen();
  const restored = (await call()).data;
  assert.equal(cancels, 1);
  assert.equal(restored.content, "original group text");
  assert.equal(restored.attachments[0].id, file.id);
  assert.equal(f.engine.turns(f.k)[0].state, "cancelled");
  await f.engine.handle({
    ...f.args,
    upstream,
    action: `turns/${saved.id}/edit-draft`,
    method: "DELETE",
  });
  assert.equal(consumes, 1);
  assert.equal(f.engine.turns(f.k)[0].edit_consumed, true);
});

test("a native queue claim race rejects edit without creating a draft or cancelling the active reply", async (t) => {
  const f = await fixture(t);
  f.setHold(true);
  const request = (
    await f.call("messages", "POST", {
      client_id: randomUUID(),
      content: "keep running",
    })
  ).data;
  await f.flush();
  const saved = f.engine.turns(f.k)[0];
  saved.state = "queued";
  f.engine.saveTurn(saved);
  let attempts = 0;
  const upstream = async (endpoint, init) => {
    if (endpoint.includes("/cancel?")) {
      attempts++;
      throw Object.assign(Error("task is no longer queued"), { status: 409 });
    }
    return f.args.upstream(endpoint, init);
  };
  await assert.rejects(
    f.engine.handle({
      ...f.args,
      upstream,
      action: `turns/${request.turn_id}/edit`,
      method: "POST",
    }),
    (e) => e.status === 409,
  );
  const turn = f.engine.turns(f.k)[0];
  assert.equal(attempts, 1);
  assert.equal(turn.edit_draft, undefined);
  assert.equal(turn.cancel_requested, undefined);
  assert.equal(turn.edit_attempted, false);
});

test("discussing an automation report shares bounded context while leaving its output out of group Issue comments", async (t) => {
  const f = await fixture(t),
    ap = randomUUID();
  const report = f.engine.insert(f.k, `automation:${ap}:run`, {
    role: "assistant",
    speaker: "News",
    content: "standalone-report-fact-932",
    created_at: new Date().toISOString(),
    local_only: true,
    automation: { id: ap, run_id: "run", issue_id: "independent-report" },
  });
  f.engine.automationFeed.access.set(JSON.stringify([f.k, ap]), true);
  const result = (
    await f.call("messages", "POST", {
      client_id: randomUUID(),
      content: "请分析日报",
      topic_id: report,
      agent_id: "b",
    })
  ).data;
  await f.flush();
  assert.equal(
    f.engine.turns(f.k).find((t) => t.id === result.turn_id).state,
    "completed",
  );
  const prompt = f.calls
    .filter((c) => c.endpoint.endsWith("/messages") && c.method === "POST")
    .at(-1).body.content;
  assert.match(prompt, /standalone-report-fact-932/);
  assert.ok(
    f.comments.every((c) => !c.content.includes("standalone-report-fact-932")),
  );
  assert.ok(f.engine.turns(f.k).at(-1).context.bytes <= 16000);
});

test("uncertain queue edit retries only after a fresh queued check, and preserves a reply already claimed", async (t) => {
  for (const status of ["queued", "running"]) {
    const f = await fixture(t);
    f.setHold(true);
    await f.call("messages", "POST", {
      client_id: randomUUID(),
      content: "safely recover this input",
    });
    await f.flush();
    const saved = f.engine.turns(f.k)[0];
    saved.state = "queued";
    f.engine.saveTurn(saved);
    let attempts = 0;
    const upstream = async (endpoint, init) => {
      if (endpoint.endsWith("/draft-restores")) return { restores: [] };
      if (endpoint.endsWith("/pending-task"))
        return { task_id: saved.task_id, status, queued_tasks: [] };
      if (endpoint.includes("/cancel?")) {
        attempts++;
        if (attempts === 1)
          throw Error("connection failed before confirmation");
        return {
          cancelled_chat_message: {
            restore_to_input: true,
            chat_session_id: saved.session_id,
            message_id: saved.native_message_id,
            attachments: [],
          },
        };
      }
      return f.args.upstream(endpoint, init);
    };
    const call = () =>
      f.engine.handle({
        ...f.args,
        upstream,
        action: `turns/${saved.id}/edit`,
        method: "POST",
      });
    await assert.rejects(call(), /connection failed/);
    await assert.rejects(
      f.call(`turns/${saved.id}/cancel`, "POST"),
      (e) => e.status === 409,
    );
    if (status === "queued") {
      assert.equal((await call()).data.content, "safely recover this input");
      assert.equal(attempts, 2);
    } else {
      await assert.rejects(call(), (e) => e.status === 409);
      assert.equal(attempts, 1);
      assert.equal(f.engine.turns(f.k)[0].state, "running");
      assert.equal(f.engine.turns(f.k)[0].edit_draft, undefined);
    }
  }
});

test("group sidebar work state survives reload and clears after completion or archive", async (t) => {
  const f = await fixture(t);
  f.setHold(true);
  await f.send();
  await f.flush();
  assert.deepEqual(
    f.engine.decorate(f.group, "user", "workspace").work_states,
    ["running"],
  );
  await f.reopen();
  assert.deepEqual(
    f.engine.decorate(f.group, "user", "workspace").work_states,
    ["running"],
  );
  f.group.status = "archived";
  assert.deepEqual(
    f.engine.decorate(f.group, "user", "workspace").work_states,
    [],
  );
  f.group.status = "active";
  for (const answer of f.answers.values()) answer.hold = false;
  await f.call("sync", "POST");
  await f.flush();
  assert.deepEqual(
    f.engine.decorate(f.group, "user", "workspace").work_states,
    [],
  );
});

test("different Agents run together while each Agent's next question remains FIFO", async (t) => {
  const f = await fixture(t);
  f.setHold(true);
  await f.send("a", "first-A");
  await f.flush();
  await f.send("b", "first-B");
  await f.flush();
  assert.equal(f.sessions.length, 2, "B must start while A has no reply");
  assert.deepEqual(
    f.engine.turns(f.k).map((t) => t.state),
    ["running", "running"],
  );
  assert.equal(
    (await f.call("conversation")).data.turns.filter(
      (t) => t.state === "running",
    ).length,
    2,
  );
  await f.send("a", "second-A");
  await f.send("b", "second-B");
  await f.flush();
  assert.equal(f.sessions.length, 2, "same-Agent follow-ups remain queued");
  const firstA = f.sessions.find((s) => s.agent_id === "a"),
    firstB = f.sessions.find((s) => s.agent_id === "b");
  f.answers.get(firstB.task).hold = false;
  f.engine.wake(f.k);
  await f.flush();
  assert.equal(f.sessions.length, 3, "B advances independently of the held A");
  assert.equal(f.sessions[2].agent_id, "b");
  assert.match(f.sessions[2].user.content, /Bob follows cedar-726/);
  assert(!f.sessions[2].user.content.includes("Alice confirms cedar-726"));
  f.answers.get(firstA.task).hold = false;
  f.engine.wake(f.k);
  await f.flush();
  assert.equal(f.sessions.length, 4);
  assert.equal(f.sessions[3].agent_id, "a");
  assert.match(f.sessions[3].user.content, /Alice confirms cedar-726/);
  const count = f.calls.filter(
    (c) => c.method === "POST" && c.endpoint.endsWith("/messages"),
  ).length;
  await f.reopen();
  f.engine.wake(f.k);
  await f.flush();
  assert.equal(
    f.calls.filter(
      (c) => c.method === "POST" && c.endpoint.endsWith("/messages"),
    ).length,
    count,
    "restart does not resend active tasks",
  );
  const activeA = f.engine
    .turns(f.k)
    .find((t) => t.agent_id === "a" && t.state === "running");
  await f.call(`turns/${activeA.id}/cancel`, "POST");
  await f.flush();
  assert.equal(
    f.engine.turns(f.k).find((t) => t.id === activeA.id).state,
    "cancelled",
  );
  assert.equal(
    f.engine.turns(f.k).find((t) => t.agent_id === "b" && t.state === "running")
      .state,
    "running",
  );
});

test("an uncertain send in one Agent lane does not block or duplicate another Agent", async (t) => {
  const f = await fixture(t);
  f.setHold(true);
  const original = f.args.upstream;
  let hideConfirmation = true;
  f.args.upstream = async (endpoint, init) => {
    const a = f.sessions.find((s) => s.agent_id === "a");
    if (
      hideConfirmation &&
      a &&
      endpoint.startsWith(`/api/chat/sessions/${a.id}/messages/page`)
    )
      return { messages: [], has_more: false };
    return original(endpoint, init);
  };
  f.loseSend();
  await f.send("a", "uncertain A");
  await f.flush();
  assert.equal(f.engine.turns(f.k)[0].state, "uncertain");
  await f.send("b", "independent B");
  await f.flush();
  assert.deepEqual(
    f.engine.turns(f.k).map((t) => t.state),
    ["uncertain", "running"],
  );
  assert.equal(f.sessions.length, 2);
  assert.equal(
    f.calls.filter(
      (c) => c.method === "POST" && c.endpoint.endsWith("/messages"),
    ).length,
    2,
  );
  hideConfirmation = false;
  f.engine.wake(f.k);
  await f.flush();
  assert.deepEqual(
    f.engine.turns(f.k).map((t) => t.state),
    ["running", "running"],
  );
  assert.equal(
    f.calls.filter(
      (c) => c.method === "POST" && c.endpoint.endsWith("/messages"),
    ).length,
    2,
  );
});

test("one Agent's failing native poll leaves other Agents able to finish and archive", async (t) => {
  const f = await fixture(t);
  f.setHold(true);
  await f.send("a", "hold A");
  await f.flush();
  const a = f.sessions[0],
    original = f.args.upstream;
  f.args.upstream = async (endpoint, init) => {
    if (endpoint === `/api/chat/sessions/${a.id}/pending-task`)
      throw Object.assign(Error("A temporarily unavailable"), { status: 502 });
    return original(endpoint, init);
  };
  f.setHold(false);
  await f.send("b", "finish B");
  await f.flush();
  assert.deepEqual(
    f.engine.turns(f.k).map((t) => t.state),
    ["running", "completed"],
  );
  assert(f.comments.some((c) => c.content.includes("Bob follows cedar-726")));
  assert.equal(f.sessions.length, 2);
});

test("a failed user archive pauses only its own Agent and never dispatches unarchived input", async (t) => {
  const f = await fixture(t);
  f.setHold(true);
  const original = f.args.upstream;
  f.args.upstream = async (endpoint, init) => {
    if (
      endpoint.endsWith("/comments") &&
      init?.method === "POST" &&
      JSON.parse(init.body).content.includes("\n\nblocked-A")
    )
      throw Object.assign(Error("A archive rejected"), { status: 422 });
    return original(endpoint, init);
  };
  await f.send("a", "blocked-A");
  await f.flush();
  await f.send("b", "independent-B");
  await f.flush();
  assert.equal(f.sessions.length, 1);
  assert.equal(f.sessions[0].agent_id, "b");
  assert.equal(f.engine.turns(f.k)[0].state, "saving");
  assert.equal(f.engine.turns(f.k)[1].state, "running");
  assert(f.comments.some((c) => c.content.includes("independent-B")));
});

test("a reply handoff waits for its source and cannot jump over the recipient's active work", async (t) => {
  const f = await fixture(t, handoffIDs);
  f.setHold(true);
  await f.send(handoffIDs.a, "A will hand off");
  await f.flush();
  await f.send(handoffIDs.b, "B already working");
  await f.flush();
  assert.equal(f.sessions.length, 2);
  const a = f.sessions.find((s) => s.agent_id === handoffIDs.a),
    b = f.sessions.find((s) => s.agent_id === handoffIDs.b);
  assert.equal(f.engine.turns(f.k).filter((t) => t.handoff_entry).length, 0);
  Object.assign(f.answers.get(a.task), {
    content: passTo(handoffIDs.b),
    hold: false,
  });
  f.engine.wake(f.k);
  await f.flush();
  assert.equal(f.engine.turns(f.k).filter((t) => t.handoff_entry).length, 1);
  assert.equal(
    f.sessions.length,
    2,
    "B's handoff is queued until B's own earlier task finishes",
  );
  Object.assign(f.answers.get(b.task), {
    content: "B original finished",
    hold: false,
  });
  f.engine.wake(f.k);
  await f.flush();
  assert.equal(f.sessions.length, 3);
  assert.equal(f.sessions[2].agent_id, handoffIDs.b);
  assert.match(f.sessions[2].user.content, /B original finished/);
  assert.match(f.sessions[2].user.content, /Continue cedar-726/);
});

test("large groups do not starve members beyond the old twenty-step reconcile limit", async (t) => {
  const extras = Array.from({ length: 23 }, (_, i) => ({
    id: `extra-${i}`,
    name: `Extra ${i}`,
  }));
  const f = await fixture(t, { extraAgents: extras });
  f.setHold(true);
  const agents = ["a", "b", ...extras.map((a) => a.id)];
  await Promise.all(agents.map((id) => f.send(id, `parallel work for ${id}`)));
  await f.flush();
  assert.equal(f.sessions.length, agents.length);
  assert.equal(new Set(f.sessions.map((s) => s.agent_id)).size, agents.length);
  assert(f.engine.turns(f.k).every((t) => t.state === "running"));
  f.engine.wake(f.k);
  await f.flush();
  assert.equal(f.sessions.length, agents.length);
});

test("task-level 403 isolates the Agent while valid group authorization and other Agents survive", async (t) => {
  const f = await fixture(t);
  f.setHold(true);
  await f.send("a", "running A");
  await f.flush();
  const a = f.sessions[0],
    upstream = f.args.upstream;
  f.args.upstream = async (endpoint, init) => {
    if (endpoint === `/api/chat/sessions/${a.id}/pending-task`)
      throw Object.assign(Error("A task denied"), { status: 403 });
    return upstream(endpoint, init);
  };
  f.setHold(false);
  await f.send("b", "B may finish");
  await f.flush();
  assert.deepEqual(
    f.engine.turns(f.k).map((t) => t.state),
    ["running", "completed"],
  );
  assert(f.engine.actors.has(f.engine.actorKey("user", "workspace")));
  assert(f.comments.some((c) => c.content.includes("Bob follows cedar-726")));
});
test("group Issue denial stops this room's writes without removing the workspace actor", async (t) => {
  const f = await fixture(t);
  f.setHold(true);
  await f.send();
  await f.flush();
  f.deny();
  f.engine.wake(f.k);
  await f.engine.flights.get(f.k);
  assert(f.engine.actors.has(f.engine.actorKey("user", "workspace")));
  assert.equal(f.sessions.length, 1);
  assert.match(f.engine.room(f.k).error, /revoked/);
});
test("expired auth cannot evict a newer session registered during its request", async (t) => {
  const f = await fixture(t);
  const old = f.engine.actors.get(f.engine.actorKey("user", "workspace"));
  const fresh = async () => [];
  f.engine.remember("user", "workspace", fresh);
  f.engine.forgetAuth(old, { status: 401 });
  assert.equal(
    f.engine.actors.get(f.engine.actorKey("user", "workspace")).upstream,
    fresh,
  );
  f.engine.forgetAuth(
    f.engine.actors.get(f.engine.actorKey("user", "workspace")),
    { status: 401 },
  );
  assert(!f.engine.actors.has(f.engine.actorKey("user", "workspace")));
});

test("discussion without an address never creates an automatic handoff", async (t) => {
  const f = await fixture(t, handoffIDs);
  f.setHold(true);
  await f.send();
  await f.flush();
  await finishReply(
    f,
    `谢谢 Bob，无需执行任何任务。`,
  );
  assert.equal(f.sessions.length, 1);
  assert.equal(f.engine.turns(f.k).length, 1);
  const reply = f.engine.entries(f.k).find((e) => e.role === "assistant");
  assert.equal(
    (await f.call("conversation")).data.messages.find((e) => e.id === reply.id)
      .handoffs.can_resume,
    false,
  );
});

test("forward group history paginates a fixed snapshot across room sequence gaps without returning newer rows", async (t) => {
  const f = await fixture(t);
  const insert = (n) =>
    f.engine.insert(f.k, `page-${n}`, {
      role: "user",
      speaker: "Tester",
      content: `row ${n}`,
      comment_id: `saved-${n}`,
      created_at: new Date().toISOString(),
    });
  for (let n = 0; n < 230; n++) {
    if (n % 3 === 0)
      f.engine.insert(seedForeignRoom(f.engine, "gap"), `other-${n}`, {
        content: "private",
        role: "user",
      });
    insert(n);
  }
  const head = (await f.call("conversation")).data;
  const boundary = head.latest_seq;
  insert(230);
  let after = 0;
  const seen = [];
  for (let n = 0; n < 5; n++) {
    const p = (
      await f.engine.handle({
        ...f.args,
        action: "conversation",
        method: "GET",
        query: new URLSearchParams({
          after: String(after),
          through: String(boundary),
          limit: "100",
        }),
      })
    ).data;
    seen.push(...p.messages);
    if (!p.next_after) break;
    assert(p.next_after > after);
    after = p.next_after;
  }
  assert.equal(seen.length, 230);
  assert(
    seen.every((r) => r.seq <= boundary && !r.content.includes("private")),
  );
  assert.equal(new Set(seen.map((r) => r.id)).size, 230);
  await assert.rejects(
    f.engine.handle({
      ...f.args,
      action: "conversation",
      method: "GET",
      query: new URLSearchParams({ after: "10", through: "5" }),
    }),
    (e) => e.status === 400,
  );
});

test("explicit quote carries an old source and current instruction to the selected Agent with history disabled, survives restart and queue edit", async (t) => {
  const f = await fixture(t);
  const first = await f.send(
    "a",
    "Plan: modify the export handler, keep cedar-726",
  );
  await f.flush();
  const source = f.engine.entries(f.k).find((e) => e.role === "assistant");
  f.group.share_history = false;
  // Move the source outside recent history; it must still be explicit context.
  for (let i = 0; i < 10; i++)
    f.engine.insert(f.k, `noise-${i}`, {
      role: "user",
      speaker: "用户",
      content: "unrelated",
      comment_id: randomUUID(),
      created_at: new Date().toISOString(),
    });
  const client = randomUUID();
  const posted = await f.send("b", "按这条方案修改，并运行相关测试。", {
    reply_to: source.id,
    client_id: client,
  });
  await f.flush();
  const native = f.sessions.find((s) => s.agent_id === "b").user.content;
  const quote = JSON.parse(
    native.match(
      /<agent-chat-quoted-message>\n(.*?)\n<\/agent-chat-quoted-message>/s,
    )[1],
  );
  assert.equal(quote.id, source.id);
  assert.equal(quote.content, source.content);
  assert.equal(quote.speaker, "Alice");
  assert(native.endsWith("用户本次回复：\n按这条方案修改，并运行相关测试。"));
  assert.equal(
    JSON.parse(
      native.match(
        /<agent-chat-group-context>\n(.*?)\n<\/agent-chat-group-context>/s,
      )[1],
    ).recent.length,
    0,
  );
  assert.equal(posted.data.message.quoted_message.content, source.content);
  const replay = await f.send("b", "按这条方案修改，并运行相关测试。", {
    reply_to: source.id,
    client_id: client,
  });
  assert.equal(replay.data.turn_id, posted.data.turn_id);
  await assert.rejects(
    f.send("b", "按这条方案修改，并运行相关测试。", {
      reply_to: first.data.message.id,
      client_id: client,
    }),
    /同一个请求标识/,
  );
  const archived = f.comments.find((c) =>
    c.content.includes(`agent-chat-message:${posted.data.message.id}`),
  );
  assert.equal(archived.parent_id, source.comment_id);
  assert.equal(f.engine.decoded(archived, f.group.id)?.reply_to, source.id);
  await f.reopen();
  const page = await f.call("conversation");
  assert.equal(
    page.data.messages.find((e) => e.id === posted.data.message.id)
      .quoted_message.content,
    source.content,
  );
  // Queue a second message behind a held task; withdraw it without losing quote.
  f.setHold(true);
  await f.send("b", "hold lane");
  await f.flush();
  const queued = await f.send("b", "调整后再执行", { reply_to: source.id });
  await f.flush();
  const draft = await f.call(`turns/${queued.data.turn_id}/edit`, "POST");
  assert.equal(draft.data.reply_to, source.id);
  assert.equal(draft.data.quoted_message.content, source.content);
});

test("quotes reject foreign or revoked sources and queued revocation prevents Agent invocation and cached-preview leaks", async (t) => {
  const f = await fixture(t);
  const foreign = randomUUID();
  f.engine.insert(seedForeignRoom(f.engine, "quote"), "private", {
    id: foreign,
    role: "assistant",
    speaker: "Private",
    content: "SECRET",
  });
  for (const reply_to of [foreign, randomUUID(), "malformed"])
    await assert.rejects(
      f.send("b", "execute", { reply_to }),
      (e) => e.status === 400,
    );
  const original = await f.send();
  await f.flush();
  f.setHold(true);
  await f.send("b", "hold");
  await f.flush();
  const pending = await f.send("b", "execute after quote", {
    reply_to: original.data.message.id,
  });
  await f.flush();
  const view = f.engine.automationFeed.visible.bind(f.engine.automationFeed);
  f.engine.automationFeed.visible = (k, e) =>
    e.id !== original.data.message.id && view(k, e);
  await assert.rejects(
    f.send("a", "try revoked", { reply_to: original.data.message.id }),
    /引用消息不存在或不可访问/,
  );
  const page = await f.call("conversation");
  assert.deepEqual(
    page.data.messages.find((e) => e.id === pending.data.message.id)
      .quoted_message,
    { id: original.data.message.id, unavailable: true },
  );
  for (const a of f.answers.values()) a.hold = false;
  await f.flush();
  assert.equal(
    f.engine.turns(f.k).find((t) => t.id === pending.data.turn_id).state,
    "failed",
  );
  assert(
    !f.sessions.some((s) => s.user?.content.endsWith("execute after quote")),
  );
});

test("version-blocked archive survives restart and sync archives and dispatches once", async (t) => {
  const f = await fixture(t);
  f.setHold(true);
  const original = f.args.upstream;
  let blocked = true;
  f.args.upstream = async (endpoint, init) => {
    if (blocked && endpoint.endsWith("/comments") && init?.method === "POST")
      throw Object.assign(
        Error("后端版本与当前客户端不一致（需要 v0.4.29），请先核对兼容性。"),
        { status: 409 },
      );
    return original(endpoint, init);
  };
  await f.send("a", "version-recovery");
  await f.flush();
  assert.equal(f.sessions.length, 0);
  assert.equal(f.comments.length, 0);
  const entry = f.engine
    .entries(f.k)
    .find((e) => e.content === "version-recovery");
  assert(entry.archive_failed);
  assert.equal(entry.archive_uncertain, false);
  await f.reopen();
  assert(f.engine.entry(entry.id).archive_failed);
  blocked = false;
  await f.call("sync", "POST");
  await f.flush();
  assert.equal(
    f.comments.filter((c) => c.content.includes("\n\nversion-recovery")).length,
    1,
  );
  assert.equal(f.sessions.length, 1);
  assert(f.engine.entry(entry.id).comment_id);
  const archive = f.calls.find(
    (c) => c.method === "POST" && c.endpoint.endsWith("/comments"),
  );
  assert.deepEqual(archive.body.suppress_agent_ids, ["a", "b"]);
  await f.call("sync", "POST");
  await f.flush();
  assert.equal(f.comments.length, 1);
  assert.equal(f.sessions.length, 1);
});

function seedForeignRoom(engine, id) {
  const k = engine.key("foreign", "workspace", id);
  engine.db
    .prepare("INSERT OR IGNORE INTO rooms VALUES(?,?,?,?,?)")
    .run(k, "foreign", "workspace", id, "{}");
  return k;
}

test("namespaced external comments remain quotable without reusing native IDs as message IDs", async (t) => {
  const f = await fixture(t);
  const nativeID = randomUUID();
  f.comments.push({
    id: nativeID,
    author_type: "member",
    author_id: "user",
    content: "external-quote-fact",
    created_at: new Date().toISOString(),
  });
  await f.engine.syncExternal(f.k, f.args);
  const external = f.engine.entries(f.k).find((e) => e.comment_id === nativeID);
  assert(external);
  assert.notEqual(external.id, nativeID);
  assert.match(external.id, /^[a-f0-9-]{36}$/);
  assert.equal(external.topic_id, external.id);
  await f.send("b", "use this quoted evidence", { reply_to: external.id });
  await f.flush();
  assert.match(
    f.calls
      .filter((c) => c.endpoint.endsWith("/messages") && c.method === "POST")
      .at(-1).body.content,
    /external-quote-fact/,
  );
});

test("background turn and reply changes notify only their scope after durable writes and unchanged polls stay quiet", async (t) => {
  const f = await fixture(t);
  const seen = [];
  f.engine.onChange = (user, workspace, group) => {
    seen.push({
      user,
      workspace,
      group,
      turns: f.engine
        .turns(f.k)
        .map((row) => ({ id: row.id, state: row.state, task_id: row.task_id })),
    });
  };
  f.setHold(true);
  const result = await f.engine.handle({
    ...f.args,
    action: "messages",
    method: "POST",
    data: {
      client_id: randomUUID(),
      content: "Show state changes",
      agent_id: "a",
    },
  });
  await f.engine.flights.get(f.k);
  await Promise.resolve();
  const turn = f.engine
    .turns(f.k)
    .find((row) => row.id === result.data.turn_id);
  assert.ok(turn?.task_id);
  assert.ok(
    seen.some((event) =>
      event.turns.some(
        (row) => row.id === turn.id && row.task_id === turn.task_id,
      ),
    ),
  );
  assert.ok(
    seen.every(
      (event) =>
        event.user === "user" &&
        event.workspace === "workspace" &&
        event.group === f.group.id,
    ),
  );
  const count = seen.length;
  f.engine.saveTurn(turn);
  await Promise.resolve();
  assert.equal(seen.length, count);
  f.answers.get(turn.task_id).hold = false;
  f.engine.wake(f.k);
  await f.engine.flights.get(f.k);
  await Promise.resolve();
  assert.ok(
    seen.some((event) =>
      event.turns.some(
        (row) => row.id === turn.id && row.state === "completed",
      ),
    ),
  );
  assert.equal(
    f.engine.entries(f.k).filter((row) => row.role === "assistant").length,
    1,
  );
});

async function oldBlockedCaptainReply(t) {
  const f = await fixture(t, handoffIDs);
  f.setHold(true);
  await f.send();
  await f.flush();
  await finishReply(f, passTo(handoffIDs.b));
  const member = f.engine.turns(f.k).at(-1);
  delete member.handoff_policy;
  f.engine.saveTurn(member);
  await finishReply(f, passTo(handoffIDs.a));
  const parent = f.engine.turns(f.k).at(-1),
    source = f.engine.entries(f.k).at(-1);
  parent.handoff_policy = 1;
  parent.handoff_checked = true;
  source.handoff_blocked = [
    {
      agent_id: handoffIDs.a,
      name: "Alice",
      reason: "已参与此转交链，未重复唤醒",
    },
  ];
  f.engine.saveEntry(source);
  f.engine.saveTurn(parent);
  return { f, parent, source };
}
test("an old blocked captain return needs explicit resume, survives restart and deduplicates concurrent requests", async (t) => {
  const { f, source } = await oldBlockedCaptainReply(t);
  assert.equal(f.sessions.length, 2);
  assert.equal(
    (await f.call("conversation")).data.messages.at(-1).handoffs.can_resume,
    true,
  );
  await f.reopen();
  f.engine.wake(f.k);
  await f.flush();
  assert.equal(
    f.sessions.length,
    2,
    "restart must not replay checked historical transfers",
  );
  await Promise.all([
    f.call(`messages/${source.id}/handoffs`, "POST"),
    f.call(`messages/${source.id}/handoffs`, "POST"),
  ]);
  await f.flush();
  assert.equal(f.sessions.length, 3);
  assert.equal(f.sessions.at(-1).agent_id, handoffIDs.a);
  const status = f.engine.handoffView(f.k, f.engine.entry(source.id), f.group);
  assert.equal(status.can_resume, false);
  assert.equal(status.deliveries.length, 1);
  assert.equal(status.blocked.length, 0);
  await f.call(`messages/${source.id}/handoffs`, "POST");
  await f.flush();
  assert.equal(f.sessions.length, 3);
});
test("captains cannot hand off to themselves", async (t) => {
  const f = await fixture(t, handoffIDs);
  f.setHold(true);
  await f.send();
  await f.flush();
  await finishReply(f, passTo(handoffIDs.a));
  assert.equal(f.sessions.length, 1);
  assert.deepEqual(f.engine.entries(f.k).at(-1).handoff_blocked, []);
});
test("stopping a handoff chain cancels queued and running children, ignores late mentions and leaves a separate root running", async (t) => {
  const extraAgents = [{ id: randomUUID(), name: "Review" }];
  const f = await fixture(t, { ...handoffIDs, extraAgents });
  f.setHold(true);
  await f.send();
  await f.flush();
  const root = f.engine.turns(f.k)[0];
  await finishReply(f, "@Bob take over. @Review verify.");
  const children = f.engine.turns(f.k).filter((turn) => turn.root_turn === root.id);
  assert.equal(children.length, 2);
  const bob = children.find((turn) => turn.agent_id === handoffIDs.b);
  const review = children.find((turn) => turn.agent_id === extraAgents[0].id);
  f.answers.get(bob.task_id).content = "@Alice replay this late reply.";
  f.answers.get(review.task_id).content = "@Alice replay this other late reply.";
  // Keep a further delivery queued in Bob's lane, where his active turn is still ahead of it.
  await finishReply(f, "@Bob follow up when free");
  const additional = f.engine.turns(f.k).find((turn) => turn.parent_turn === review.id);
  assert.equal(additional.state, "queued");
  await f.send(handoffIDs.a, "Unrelated new root");
  await f.flush();
  const unrelated = f.engine.turns(f.k).find((turn) => turn.id !== root.id && !turn.root_turn);
  const result = await f.call(`turns/${bob.id}/stop-chain`, "POST");
  assert.deepEqual(result.data, { stopped: true });
  await f.flush();
  assert(f.calls.some((call) => call.endpoint === `/api/tasks/${bob.task_id}/cancel`));
  assert(!f.calls.some((call) => call.endpoint === `/api/tasks/${unrelated.task_id}/cancel`));
  assert.equal(f.engine.turns(f.k).find((turn) => turn.id === additional.id).state, "cancelled");
  assert.equal(f.engine.turns(f.k).find((turn) => turn.id === unrelated.id).state, "running");
  const source = f.engine.entries(f.k).find((entry) => entry.turn_id === root.id && entry.role === "assistant");
  assert.equal(f.engine.handoffView(f.k, f.engine.entry(source.id), f.group).stopped, true);
  await f.reopen();
  await assert.rejects(f.call(`messages/${source.id}/handoffs`, "POST"), { status: 409 });
  await f.call(`turns/${root.id}/stop-chain`, "POST");
  await f.flush();
  assert.equal(f.engine.turns(f.k).filter((turn) => turn.root_turn === root.id).length, 3);
});

test("stopping an uncertain handoff lets the native acknowledgement reconcile and then cancels that task once", async (t) => {
  const f = await fixture(t, handoffIDs);
  f.setHold(true);
  await f.send();
  await f.flush();
  f.loseSend();
  await finishReply(f, "@Bob follow up.");
  const child = f.engine.turns(f.k).at(-1);
  const task = f.sessions.at(-1).task;
  f.answers.get(task).content = "@Alice this late answer must not continue.";
  await f.call(`turns/${child.id}/stop-chain`, "POST");
  await f.flush();
  assert.equal(f.sessions.length, 2);
  assert.equal(f.engine.turns(f.k).at(-1).state, "cancelled");
  assert.equal(f.calls.filter((call) => call.endpoint === `/api/tasks/${task}/cancel`).length, 1);
});
test("resuming a captain return preserves native invocation permission failures without silent retries", async (t) => {
  const { f, source } = await oldBlockedCaptainReply(t);
  f.denyAgent(handoffIDs.a);
  await f.call(`messages/${source.id}/handoffs`, "POST");
  await f.flush();
  const child = f.engine.turns(f.k).at(-1);
  assert.equal(child.agent_id, handoffIDs.a);
  assert.equal(child.state, "failed");
  assert.match(child.error, /forbidden/);
  assert.equal(f.sessions.length, 2);
  const attempts = f.calls.filter(
    (c) => c.endpoint === "/api/chat/sessions" && c.method === "POST",
  ).length;
  await f.call(`messages/${source.id}/handoffs`, "POST");
  f.engine.wake(f.k);
  await f.flush();
  assert.equal(
    f.calls.filter(
      (c) => c.endpoint === "/api/chat/sessions" && c.method === "POST",
    ).length,
    attempts,
  );
});
test("old captain recovery is unavailable for archived groups, cancelled parents or changed rosters", async (t) => {
  const { f, parent, source } = await oldBlockedCaptainReply(t);
  for (const mutate of [
    () => {
      f.group.status = "archived";
    },
    () => {
      f.group.status = "active";
      parent.cancel_requested = true;
      f.engine.saveTurn(parent);
    },
    () => {
      parent.cancel_requested = false;
      f.engine.saveTurn(parent);
      f.group.agent_ids = [handoffIDs.b];
    },
  ]) {
    mutate();
    assert.equal(
      f.engine.handoffView(f.k, f.engine.entry(source.id), f.group).can_resume,
      false,
    );
  }
  assert.equal(f.sessions.length, 2);
});
