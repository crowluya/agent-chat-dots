import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  OrcaGroups,
  groupSnapshot,
  resolveOperationClientId,
} from "../server/providers/orca/group-chat.mjs";
import { OrcaChat } from "../server/providers/orca/chat.mjs";
import {
  listenJournal,
  mergeJournalFrame,
  mergeSubmissions,
  messageText,
} from "../server/providers/orca/journal-stream.mjs";
import { readPairing } from "../server/providers/orca/paired.mjs";

const botId = "authorized-bot";
const run = {
  kind: "status",
  turnLifecycle: {
    turnId: "turn-qa",
    userItemId: "orca:operation",
    state: "running",
  },
};
const reply = {
  itemId: "reply",
  revision: 1,
  sequence: 3,
  turnScope: { kind: "turn", turnItemId: "turn" },
  body: {
    kind: "message",
    role: "assistant",
    blocks: [{ type: "text", text: "Hello" }],
  },
};
const snapshot = {
  epoch: "epoch",
  items: [{ itemId: "turn", revision: 1, sequence: 2, body: run }, reply],
  working: true,
  latestTurn: { itemId: "turn", turn: run.turnLifecycle },
};
test("Orca native journal folds ordered text appends, ignores replay, and applies removal and reset", () => {
  const append = {
    ...reply,
    revision: 2,
    textAppend: { from: 5, text: " world" },
    body: { ...reply.body, blocks: [{ type: "text", text: "" }] },
  };
  const update = {
    type: "batch",
    batch: { cursor: { epoch: "epoch", sequence: 4 }, items: [append] },
    working: true,
  };
  const partial = mergeJournalFrame(snapshot, update);
  assert.equal(messageText(partial.items[1]), "Hello world");
  assert.equal(
    messageText(mergeJournalFrame(partial, update).items[1]),
    "Hello world",
  );
  assert.throws(
    () => mergeJournalFrame({ ...snapshot, items: [] }, update),
    /text base/,
  );
  assert.equal(
    mergeJournalFrame(partial, {
      ...update,
      batch: { ...update.batch, items: [], removedItemIds: ["reply"] },
    }).items.length,
    1,
  );
  const reset = { ...snapshot, epoch: "replacement" };
  assert.equal(
    mergeJournalFrame(partial, { type: "reset", page: reset }),
    reset,
  );
});

test("Orca asks for visible live text and applies multiple appends at the same native cursor and revision", () => {
  const frames = [];
  const errors = [];
  const signal = new AbortController().signal;
  const cursor = { epoch: "epoch", sequence: 3 };
  function subscribe(method, params, runtime, subscriptionSignal, receive) {
    assert.equal(method, "agentSession.subscribe");
    assert.equal(params.sessionId, "session");
    assert.equal(runtime, "runtime");
    assert.equal(subscriptionSignal, signal);
    assert.equal(params.capabilities.textAppend, 1);
    assert.match(params.capabilities.liveTextViewer.id, /^[a-f0-9-]{36}$/);
    assert.equal(params.capabilities.liveTextViewer.shown, true);
    assert.equal(params.capabilities.liveTextViewer.seq, 1);
    const append = (from, text) => ({
      ...reply,
      body: { ...reply.body, blocks: [{ type: "text", text: "" }] },
      textAppend: { from, text },
    });
    const batch = (items, working = true) =>
      receive({
        type: "batch",
        sessionId: "session",
        batch: { cursor, items },
        working,
      });
    receive({
      type: "snapshot",
      sessionId: "session",
      page: { ...snapshot, liveCursor: cursor },
    });
    batch([append(5, " across")]);
    batch([append(12, " the wire")]);
    batch([append(5, " across")]);
    batch(
      [
        {
          ...reply,
          body: {
            ...reply.body,
            blocks: [{ type: "text", text: "Hello across the wire!" }],
          },
        },
      ],
      false,
    );
    return () => {};
  }
  listenJournal(
    { subscribe },
    "runtime",
    "session",
    signal,
    (page) => frames.push(page),
    (error) => errors.push(error),
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(
    frames.map((page) => [messageText(page.items.at(-1)), page.working]),
    [
      ["Hello", true],
      ["Hello across", true],
      ["Hello across the wire", true],
      ["Hello across the wire", true],
      ["Hello across the wire!", false],
    ],
  );
  assert.ok(
    frames.every((page) => !Object.hasOwn(page.items.at(-1), "textAppend")),
  );
});

test("Orca direct chat shows thinking only before visible output from a running turn", () => {
  const chat = Object.create(OrcaChat.prototype);
  chat.attachmentLookup = () => () => undefined;
  const session = { title: "QA", agent: "Alpha" };
  const awaitingText = { ...snapshot, items: [snapshot.items[0]] };
  const active = chat.directSnapshot(session, awaitingText);
  assert.deepEqual(active.thinking, [
    { id: active.stopToken, author: "Alpha" },
  ]);
  assert.deepEqual(active.messages, []);
  assert.equal(chat.directSnapshot(session, snapshot).thinking, undefined);
  assert.equal(
    chat.directSnapshot(session, { ...awaitingText, working: false }).thinking,
    undefined,
  );
  assert.equal(
    chat.directSnapshot(session, {
      ...awaitingText,
      actionablePromptIds: ["confirm"],
    }).thinking,
    undefined,
  );
  assert.equal(
    chat.directSnapshot(session, {
      ...awaitingText,
      latestTurn: undefined,
    }).thinking,
    undefined,
  );
});

test("Orca group matches native replies by turn and projects only approved bot text", () => {
  const members = [{ id: botId, name: "Alpha" }];
  const group = { name: "Pair", revision: 4 };
  const room = {
    group,
    hasEarlier: true,
    messages: [
      {
        id: "posted-once",
        author: { kind: "owner" },
        sequence: 7,
        text: "@Alpha",
        turns: [
          {
            botId,
            sessionId: "member-session",
            botName: "Alpha",
            operationId: "operation",
          },
          {
            botId: "foreign",
            sessionId: "foreign-session",
            botName: "Foreign",
            operationId: "operation",
            answer: "Private",
          },
        ],
      },
    ],
  };
  const pagemap = new Map([
    [
      "member-session",
      {
        ...snapshot,
        items: [
          ...snapshot.items,
          { ...reply, itemId: "another", turnScope: { turnItemId: "other" } },
          {
            ...reply,
            itemId: "internal",
            body: {
              ...reply.body,
              role: "user",
              blocks: [{ type: "text", text: "Internal prompt" }],
            },
          },
        ],
      },
    ],
  ]);
  const grant = { botIds: new Set([botId]) };
  const beforeReply = { ...snapshot, items: [snapshot.items[0]] };
  const status = (page) =>
    groupSnapshot(room, members, new Map([["member-session", page]]), grant)
      .thinking;
  assert.deepEqual(status(beforeReply), [
    { id: "posted-once:turn:operation", author: "Alpha", botId },
  ]);
  assert.equal(status({ ...beforeReply, latestTurn: undefined }), undefined);
  assert.equal(
    status({ ...beforeReply, actionablePromptIds: ["ask"] }),
    undefined,
  );
  const result = groupSnapshot(room, members, pagemap, grant);
  assert.equal(result.thinking, undefined);
  assert.equal(result.working, true);
  assert.equal(result.before, "7");
  assert.deepEqual(
    result.messages.map((item) => item.text),
    ["@Alpha", "Hello"],
  );
  const withSummary = {
    ...room,
    messages: [
      {
        ...room.messages[0],
        turns: [{ ...room.messages[0].turns[0], reply: "Saved answer" }],
      },
    ],
  };
  const summary = groupSnapshot(withSummary, members, new Map(), {
    botIds: new Set([botId]),
  });
  assert.equal(summary.messages[1].id, result.messages[1].id);
  assert.equal(result.messages[1].streaming, true);
  assert.equal(result.members[0].working, true);
  pagemap.get("member-session").latestTurn = {
    itemId: "turn",
    turn: { ...run.turnLifecycle, state: "completed" },
  };
  assert.equal(
    groupSnapshot(room, members, pagemap, { botIds: new Set([botId]) }).working,
    false,
  );
});

test("Orca pairing must belong to the service account and point to a local runtime", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "orca-pairing-"));
  const file = path.join(directory, "offer");
  t.after(() => rm(directory, { recursive: true, force: true }));
  const offer = {
    scope: "runtime",
    endpoint: "ws://127.0.0.1:6770",
    deviceToken: "fixture-token",
    publicKeyB64: Buffer.alloc(32, 7).toString("base64"),
  };
  const write = (value) =>
    writeFile(
      file,
      "orca://pair?code=" +
        Buffer.from(JSON.stringify(value)).toString("base64url"),
      { mode: 0o600 },
    );
  await write(offer);
  assert.equal((await readPairing(file)).endpoint, offer.endpoint + "/");
  const windows = process.platform === "win32";
  if (windows) execFileSync("icacls.exe", [file, "/grant", "*S-1-1-0:R"]);
  else await chmod(file, 0o644);
  await assert.rejects(readPairing(file), { code: "orca_pairing" });
  if (windows) execFileSync("icacls.exe", [file, "/remove:g", "*S-1-1-0"]);
  else await chmod(file, 0o600);
  await write({ ...offer, endpoint: "ws://127.0.0.1.example.com:6770" });
  await assert.rejects(readPairing(file), { code: "orca_pairing" });
  await write({ ...offer, scope: "mobile" });
  await assert.rejects(readPairing(file), { code: "orca_pairing" });
});

test("Orca queued group turns map queuedMessageId to clientMessageId across consecutive messages, working state, and attention prompts", () => {
  const members = [{ id: botId, name: "Orca Assist" }];
  const sessionId = "bot-group-member-assist";
  const room = {
    group: { id: "grp-1", name: "测试", revision: 2 },
    hasEarlier: false,
    messages: [
      {
        id: "post-1",
        author: { kind: "owner" },
        sequence: 1,
        text: "@Orca Assist first",
        turns: [
          {
            botId,
            sessionId,
            botName: "Orca Assist",
            operationId: "op-direct-1",
          },
        ],
      },
      {
        id: "post-2",
        author: { kind: "owner" },
        sequence: 2,
        text: "@Orca Assist second queued",
        turns: [
          {
            botId,
            sessionId,
            botName: "Orca Assist",
            operationId: "queued-op-2",
          },
        ],
      },
      {
        id: "post-3",
        author: { kind: "owner" },
        sequence: 3,
        text: "@Orca Assist third queued",
        turns: [
          {
            botId,
            sessionId,
            botName: "Orca Assist",
            operationId: "queued-op-3",
          },
        ],
      },
    ],
  };

  const submissions = mergeSubmissions(
    [{ queuedMessageId: "queued-op-2", clientMessageId: null }],
    [
      {
        queuedMessageId: null,
        clientMessageId: "op-direct-1",
        dispatchState: "accepted",
      },
      {
        queuedMessageId: "queued-op-2",
        clientMessageId: "client-superseded-2",
        dispatchState: "rejected",
      },
      {
        queuedMessageId: "queued-op-2",
        clientMessageId: "client-accepted-2",
        dispatchState: "accepted",
      },
      {
        queuedMessageId: "queued-op-3",
        clientMessageId: "client-accepted-3",
        dispatchState: "accepted",
      },
    ],
  );

  const page = {
    epoch: "ep-1",
    submissions,
    actionablePromptIds: ["prompt-3"],
    latestTurn: {
      itemId: "turn-3",
      turn: { userItemId: "orca:client-accepted-3", state: "running" },
    },
    items: [
      {
        itemId: "turn-1",
        revision: 1,
        sequence: 1,
        body: {
          kind: "status",
          turnLifecycle: {
            userItemId: "orca:op-direct-1",
            state: "completed",
          },
        },
      },
      {
        itemId: "reply-1",
        revision: 1,
        sequence: 2,
        turnScope: { kind: "turn", turnItemId: "turn-1" },
        body: {
          kind: "message",
          role: "assistant",
          blocks: [{ type: "text", text: "Reply ONE" }],
        },
      },
      {
        itemId: "turn-2",
        revision: 1,
        sequence: 3,
        body: {
          kind: "status",
          turnLifecycle: {
            userItemId: "orca:client-accepted-2",
            state: "completed",
          },
        },
      },
      {
        itemId: "reply-2",
        revision: 1,
        sequence: 4,
        turnScope: { kind: "turn", turnItemId: "turn-2" },
        body: {
          kind: "message",
          role: "assistant",
          blocks: [{ type: "text", text: "Reply TWO" }],
        },
      },
      {
        itemId: "turn-3",
        revision: 1,
        sequence: 5,
        body: {
          kind: "status",
          turnLifecycle: {
            userItemId: "orca:client-accepted-3",
            state: "running",
          },
        },
      },
      {
        itemId: "reply-3",
        revision: 1,
        sequence: 6,
        turnScope: { kind: "turn", turnItemId: "turn-3" },
        body: {
          kind: "message",
          role: "assistant",
          blocks: [{ type: "text", text: "Reply THREE partial" }],
        },
      },
    ],
  };

  assert.equal(resolveOperationClientId(page, "op-direct-1"), "op-direct-1");
  assert.equal(
    resolveOperationClientId(page, "queued-op-2"),
    "client-accepted-2",
  );
  assert.equal(
    resolveOperationClientId(page, "queued-op-3"),
    "client-accepted-3",
  );

  const runningSnap = groupSnapshot(
    room,
    members,
    new Map([[sessionId, page]]),
    {
      botIds: new Set([botId]),
    },
  );
  assert.equal(runningSnap.working, true);
  assert.equal(runningSnap.needsAttention, true);
  assert.deepEqual(
    runningSnap.messages.map((m) => [m.role, m.text]),
    [
      ["user", "@Orca Assist first"],
      ["assistant", "Reply ONE"],
      ["user", "@Orca Assist second queued"],
      ["assistant", "Reply TWO"],
      ["user", "@Orca Assist third queued"],
      ["assistant", "Reply THREE partial"],
    ],
  );

  // After turn 3 completes and prompt clears, working & needsAttention clear without losing replies.
  const donePage = {
    ...page,
    actionablePromptIds: [],
    latestTurn: {
      itemId: "turn-3",
      turn: { userItemId: "orca:client-accepted-3", state: "completed" },
    },
  };
  const doneSnap = groupSnapshot(
    room,
    members,
    new Map([[sessionId, donePage]]),
    { botIds: new Set([botId]) },
  );
  assert.equal(doneSnap.working, false);
  assert.equal(doneSnap.needsAttention, false);
  assert.equal(doneSnap.messages.length, 6);
});

test("OrcaGroups.view resolves queued turns across paginated member history without losing submissions", async () => {
  const sessionId = "bot-group-member-01";
  let historyReads = 0;
  const paired = {
    async call(method, params) {
      if (method === "bots.list")
        return {
          botsEnabled: true,
          bots: [{ id: botId, name: "Orca Assist" }],
        };
      if (method === "agentSession.history") {
        historyReads++;
        if (!params.cursor) {
          return {
            ok: true,
            page: {
              sessionId,
              epoch: "ep",
              hasOlder: true,
              window: { nextCursor: { epoch: "ep", sequence: 20 } },
              submissions: [
                {
                  queuedMessageId: "queued-old",
                  clientMessageId: "client-old",
                  dispatchState: "accepted",
                },
              ],
              items: [],
            },
          };
        }
        return {
          ok: true,
          page: {
            sessionId,
            epoch: "ep",
            hasOlder: false,
            submissions: [],
            items: [
              {
                itemId: "turn-old",
                revision: 1,
                sequence: 10,
                body: {
                  kind: "status",
                  turnLifecycle: {
                    userItemId: "orca:client-old",
                    state: "completed",
                  },
                },
              },
              {
                itemId: "reply-old",
                revision: 1,
                sequence: 11,
                turnScope: { kind: "turn", turnItemId: "turn-old" },
                body: {
                  kind: "message",
                  role: "assistant",
                  blocks: [{ type: "text", text: "Recovered from page 2" }],
                },
              },
            ],
          },
        };
      }
      assert.fail("Unexpected method: " + method);
    },
  };
  const groups = new OrcaGroups(
    paired,
    () => null,
    (id) => id,
  );
  const room = {
    group: {
      id: "g1",
      name: "测试",
      revision: 1,
      members: [{ botId, sessionId }],
    },
    hasEarlier: false,
    messages: [
      {
        id: "p1",
        author: { kind: "owner" },
        sequence: 1,
        text: "@Orca Assist older queued",
        turns: [
          {
            botId,
            sessionId,
            botName: "Orca Assist",
            operationId: "queued-old",
          },
        ],
      },
    ],
  };
  const { snapshot } = await groups.view(
    room,
    { botIds: new Set([botId]) },
    "rt-1",
  );
  assert.equal(historyReads, 2);
  assert.deepEqual(
    snapshot.messages.map((m) => m.text),
    ["@Orca Assist older queued", "Recovered from page 2"],
  );
});

test("OrcaGroups.listen resolves queued Bot replies live even when incremental batch frames omit submissions", async () => {
  const sessionId = "bot-group-member-live";
  const group = {
    id: "grp-live",
    hostId: "local",
    name: "验收群",
    revision: 1,
    members: [{ botId, sessionId }],
  };
  let currentRoom = {
    group,
    hasEarlier: false,
    messages: [
      {
        id: "post-a",
        author: { kind: "owner" },
        sequence: 1,
        text: "@Orca Assist msg A",
        turns: [
          { botId, sessionId, botName: "Orca Assist", operationId: "op-a" },
        ],
      },
    ],
  };
  let historySubmissions = [];
  let clientEventsCb;
  let journalCb;
  const paired = {
    async call(method, params) {
      if (method === "bots.list")
        return {
          botsEnabled: true,
          bots: [{ id: botId, name: "Orca Assist" }],
        };
      if (method === "bots.groups.read") return currentRoom;
      if (method === "agentSession.history") {
        return {
          ok: true,
          page: {
            sessionId,
            epoch: "ep-live",
            hasOlder: false,
            submissions: historySubmissions,
            items: [
              {
                itemId: "turn-a",
                revision: 1,
                sequence: 1,
                body: {
                  kind: "status",
                  turnLifecycle: {
                    userItemId: "orca:op-a",
                    state: "completed",
                  },
                },
              },
              {
                itemId: "reply-a",
                revision: 1,
                sequence: 2,
                turnScope: { kind: "turn", turnItemId: "turn-a" },
                body: {
                  kind: "message",
                  role: "assistant",
                  blocks: [{ type: "text", text: "Answer A" }],
                },
              },
            ],
          },
        };
      }
      assert.fail("Unexpected call: " + method);
    },
    subscribe(method, _params, _rt, _signal, receive) {
      if (method === "runtime.clientEvents.subscribe") clientEventsCb = receive;
      if (method === "agentSession.subscribe") journalCb = receive;
      return () => {};
    },
  };

  const groups = new OrcaGroups(
    paired,
    () => null,
    (id) => id,
  );
  const emitted = [];
  const ac = new AbortController();
  await groups.listen(
    group,
    { botIds: new Set([botId]) },
    "rt-1",
    ac.signal,
    (snap) => emitted.push(snap),
    (err) => assert.fail("Unexpected error: " + err),
  );
  assert.deepEqual(
    emitted.at(-1).messages.map((m) => m.text),
    ["@Orca Assist msg A", "Answer A"],
  );

  // Initial subscribe snapshot
  journalCb({
    type: "snapshot",
    sessionId,
    page: {
      sessionId,
      epoch: "ep-live",
      hasOlder: false,
      submissions: [],
      items: [
        {
          itemId: "turn-a",
          revision: 1,
          sequence: 1,
          body: {
            kind: "status",
            turnLifecycle: { userItemId: "orca:op-a", state: "completed" },
          },
        },
        {
          itemId: "reply-a",
          revision: 1,
          sequence: 2,
          turnScope: { kind: "turn", turnItemId: "turn-a" },
          body: {
            kind: "message",
            role: "assistant",
            blocks: [{ type: "text", text: "Answer A" }],
          },
        },
      ],
    },
  });

  // User sends queued message B while Bot is busy -> room updates with queued-b
  currentRoom = {
    ...currentRoom,
    messages: [
      ...currentRoom.messages,
      {
        id: "post-b",
        author: { kind: "owner" },
        sequence: 2,
        text: "@Orca Assist msg B",
        turns: [
          {
            botId,
            sessionId,
            botName: "Orca Assist",
            operationId: "queued-b",
          },
        ],
      },
    ],
  };
  clientEventsCb({ type: "botsChanged", kinds: ["groups"] });
  await new Promise((r) => setTimeout(r, 20));

  // Orca dequeues msg B under client-b; history now records queued-b -> client-b,
  // while the live batch frame intentionally omits submissions.
  historySubmissions = [
    {
      queuedMessageId: "queued-b",
      clientMessageId: "client-b",
      dispatchState: "accepted",
    },
  ];
  journalCb({
    type: "batch",
    sessionId,
    working: true,
    latestTurn: {
      itemId: "turn-b",
      turn: { userItemId: "orca:client-b", state: "running" },
    },
    batch: {
      cursor: { epoch: "ep-live", sequence: 4 },
      items: [
        {
          itemId: "turn-b",
          revision: 1,
          sequence: 3,
          body: {
            kind: "status",
            turnLifecycle: { userItemId: "orca:client-b", state: "running" },
          },
        },
        {
          itemId: "reply-b",
          revision: 1,
          sequence: 4,
          turnScope: { kind: "turn", turnItemId: "turn-b" },
          body: {
            kind: "message",
            role: "assistant",
            blocks: [{ type: "text", text: "Ans" }],
          },
        },
      ],
    },
  });
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(emitted.at(-1).working, true);
  assert.deepEqual(
    emitted.at(-1).messages.map((m) => m.text),
    ["@Orca Assist msg A", "Answer A", "@Orca Assist msg B", "Ans"],
  );

  // Subsequent textAppend chunk streams smoothly and completes
  journalCb({
    type: "batch",
    sessionId,
    working: false,
    latestTurn: {
      itemId: "turn-b",
      turn: { userItemId: "orca:client-b", state: "completed" },
    },
    batch: {
      cursor: { epoch: "ep-live", sequence: 5 },
      items: [
        {
          itemId: "reply-b",
          revision: 2,
          sequence: 4,
          turnScope: { kind: "turn", turnItemId: "turn-b" },
          textAppend: { from: 3, text: "wer B" },
          body: {
            kind: "message",
            role: "assistant",
            blocks: [{ type: "text", text: "" }],
          },
        },
      ],
    },
  });

  assert.equal(emitted.at(-1).working, false);
  assert.deepEqual(
    emitted.at(-1).messages.map((m) => m.text),
    ["@Orca Assist msg A", "Answer A", "@Orca Assist msg B", "Answer B"],
  );
  ac.abort();
});

test("OrcaChat.listen emits initial history immediately and never clears restored messages on a thinner subscribe snapshot", async () => {
  const nativeId = "direct-session-1234";
  const project = {
    id: "proj-1",
    displayName: "Demo",
    sourceRepoIds: ["repo-1"],
  };
  const tree = {
    id: "wt-1",
    instanceId: "inst-1",
    projectId: "proj-1",
    repoId: "repo-1",
    hostId: "local",
    displayName: "Main",
  };
  const rpc = async (method) => {
    if (method === "status.get")
      return { runtimeProtocolVersion: 3, runtimeId: "rt-1", capabilities: [] };
    if (method === "project.list") return { projects: [project] };
    if (method === "worktree.list") return { worktrees: [tree] };
    if (method === "agentSession.agents")
      return { agents: [{ agent: "codex" }] };
    if (method === "preflight.installedAgents") return { agents: ["codex"] };
    if (method === "agent.list")
      return {
        agents: [
          {
            hostId: "local",
            kind: "chat",
            agent: "codex",
            title: "Direct Demo",
            orcaSessionId: nativeId,
            worktreeId: "wt-1",
            state: "idle",
          },
        ],
      };
    if (method === "agentSession.history")
      return {
        ok: true,
        page: {
          sessionId: nativeId,
          epoch: "ep-1",
          fence: 2,
          working: false,
          hasOlder: true,
          window: { nextCursor: { epoch: "ep-1", sequence: 1 } },
          items: [
            {
              itemId: "u-1",
              revision: 1,
              sequence: 1,
              body: {
                kind: "message",
                role: "user",
                blocks: [{ type: "text", text: "Older user message" }],
              },
            },
            {
              itemId: "a-1",
              revision: 1,
              sequence: 2,
              body: {
                kind: "message",
                role: "assistant",
                blocks: [{ type: "text", text: "Older assistant reply" }],
              },
            },
          ],
        },
      };
    assert.fail("Unexpected rpc: " + method);
  };
  let journalCb;
  const paired = {
    subscribe(_method, _params, _rt, _signal, receive) {
      journalCb = receive;
      return () => {};
    },
    close() {},
  };
  const orca = new OrcaChat({
    rpc,
    paired,
    grants: [{ userId: "u1", workspaceId: "w1", projectIds: ["proj-1"] }],
  });
  const grant = orca.access("u1", "w1");
  const cat = await orca.catalog(grant);
  const directId = cat.conversations[0].id;
  const emitted = [];
  const ac = new AbortController();
  await orca.listen(
    grant,
    "direct",
    directId,
    ac.signal,
    (snap) => emitted.push(snap),
    (err) => assert.fail("Unexpected error: " + err),
  );
  // First snapshot emitted immediately from history before any subscribe frame arrives
  assert.equal(emitted.length, 1);
  assert.deepEqual(
    emitted[0].messages.map((m) => m.text),
    ["Older user message", "Older assistant reply"],
  );
  assert.equal(emitted[0].before, "ep-1:1");

  // Subscribe delivers a thinner/empty snapshot on the same epoch -> restored history is preserved!
  journalCb({
    type: "snapshot",
    sessionId: nativeId,
    page: {
      sessionId: nativeId,
      epoch: "ep-1",
      fence: 2,
      working: false,
      hasOlder: false,
      items: [],
    },
  });
  assert.deepEqual(
    emitted.at(-1).messages.map((m) => m.text),
    ["Older user message", "Older assistant reply"],
  );
  assert.equal(emitted.at(-1).before, "ep-1:1");

  // Streaming batch appends a new message cleanly on top of restored history
  journalCb({
    type: "batch",
    sessionId: nativeId,
    working: true,
    batch: {
      cursor: { epoch: "ep-1", sequence: 3 },
      items: [
        {
          itemId: "u-2",
          revision: 1,
          sequence: 3,
          body: {
            kind: "message",
            role: "user",
            blocks: [{ type: "text", text: "New turn" }],
          },
        },
      ],
    },
  });
  assert.equal(emitted.at(-1).working, true);
  assert.deepEqual(
    emitted.at(-1).messages.map((m) => m.text),
    ["Older user message", "Older assistant reply", "New turn"],
  );
  ac.abort();
  orca.close();
});
