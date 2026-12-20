import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { OrcaChat } from "../server/providers/orca/chat.mjs";
import { handleBotProfile } from "../server/providers/orca/bot-profile.mjs";
import { orcaTransport } from "../server/providers/orca/transport.mjs";

const project = {
  id: "github:owner/example",
  displayName: "Example",
  sourceRepoIds: ["repo-id"],
};
const tree = {
  id: "repo::/private/worktree",
  instanceId: "example-tree-instance",
  projectId: null,
  repoId: "repo-id",
  hostId: "local",
  displayName: "Main",
};
const scope = {
  userId: "fixture-user",
  workspaceId: "fixture-scope",
  projectIds: [project.id],
};
const request = "1795959638197-f93195fbd8d64f73bc6507a4b725108c";

test("Orca Bot settings round-trip schedules and item stale limits through the native Bot update", async () => {
  const bot = { id: "bot", name: "Example", agent: "codex" };
  const target = { runtimeId: "host", botRecord: bot, canManageBot: true };
  const updates = [];
  const paired = {
    async call(method, params, runtimeId) {
      assert.equal(runtimeId, "host");
      if (method === "bots.agentChoices") return { agents: ["codex"] };
      assert.equal(method, "bots.update");
      assert.equal(params.botId, bot.id);
      updates.push(params.updates);
      const activity = { ...params.updates };
      if (activity.lookAround)
        activity.lookAround = { ...bot.lookAround, ...activity.lookAround };
      Object.assign(bot, activity);
      return { bot };
    },
  };
  const profile = (method, body = {}, scope = target) =>
    handleBotProfile(paired, scope, method, "bot-profile", body, () => {});

  const original = await profile("GET");
  assert.deepEqual(original.activity, {
    lookAround: { on: true, every: "every-4h", weekdaysOnly: true, focus: "" },
    tidyUp: { on: true, every: "night" },
    itemsStale: 5,
  });

  bot.lookAround = {
    ...original.activity.lookAround,
    focus: "Existing",
    since: 42,
  };
  const saved = await profile("POST", {
    lookAround: { weekdaysOnly: false },
    tidyUp: { on: false, every: "week" },
    itemsStale: "never",
  });
  assert.deepEqual(updates, [
    {
      lookAround: { weekdaysOnly: false },
      tidyUp: { on: false, every: "week" },
      itemsStale: "never",
    },
  ]);
  assert.equal(bot.lookAround.since, 42);
  assert.equal(saved.activity.lookAround.focus, "Existing");
  assert.deepEqual((await profile("GET")).activity, saved.activity);

  for (const invalid of [
    { lookAround: { since: 0 } },
    { lookAround: null },
    { tidyUp: { every: "tomorrow" } },
    { itemsStale: "7" },
  ])
    await assert.rejects(profile("POST", invalid), { status: 400 });
  await assert.rejects(
    profile("POST", { itemsStale: 7 }, { ...target, canManageBot: false }),
    { status: 403 },
  );

  bot.agent = "cursor";
  assert.equal((await profile("GET")).activity.lookAround, null);
  await assert.rejects(profile("POST", { lookAround: { on: true } }), {
    status: 400,
  });
  assert.equal(updates.length, 1);
});

test("Bot chats resolve only the granted bot's current Home and use Orca's native queue", async (t) => {
  const bot = {
    id: "allowed",
    name: "Visible bot",
    agent: "codex",
    chatSessionId: "bot-allowed-home",
    launch: { model: "agent-model", options: { effort: "high", extra: "private" } },
  };
  const hiddenBot = {
    id: "hidden",
    name: "Other bot",
    chatSessionId: "bot-hidden-home",
  };
  const queueEntry = {
    messageId: "queued-draft",
    state: "waiting",
    body: {
      kind: "message",
      role: "user",
      blocks: [{ type: "text", text: "Visible draft" }],
    },
  };
  const calls = [];
  let botGoal = null;
  let replaceHomeOnHistory = false;

  let capabilities = ["agent-session.queued-messages.v2"];
  const orca = new OrcaChat({
    grants: [
      { userId: "viewer", workspaceId: "granted", botIds: [bot.id] },
      { userId: "owner", workspaceId: "granted", botIds: [bot.id], manageBotIds: [bot.id] },
      { userId: "viewer", workspaceId: "other", botIds: [hiddenBot.id] },
    ],
    async rpc(method, params) {
      calls.push([method, params]);
      if (method === "status.get")
        return {
          runtimeProtocolVersion: 3,
          appVersion: "1.4.282",
          runtimeId: "host",
          capabilities,
        };
      if (method === "agentSession.options") {
        assert.equal(params.sessionId, bot.chatSessionId);
        return { threadGoal: { current: botGoal } };
      }
      if (method === "agentSession.threadGoal") {
        assert.equal(params.envelope.sessionId, bot.chatSessionId);
        assert.equal(params.envelope.expectedRuntimeFence, 3);
        const { change } = params;
        if (change.kind === "set")
          botGoal = { objective: change.objective, status: "active" };
        if (change.kind === "status")
          botGoal = { ...botGoal, status: change.status };
        if (change.kind === "clear") botGoal = null;
        return { ok: true, value: { change: change.kind } };
      }
      if (method === "agentSession.history") {
        if (replaceHomeOnHistory) bot.chatSessionId = "bot-replacement-home";
        return {
          ok: true,
          page: {
            sessionId: params.sessionId,
            fence: 3,
            items: [
              {
                itemId: "bot-history-reply",
                observedAt: Date.parse("2026-11-28T01:04:33.000Z"),
                body: {
                  kind: "message",
                  role: "assistant",
                  blocks: [{ type: "text", text: "Historic reply" }],
                },
              },
              {
                itemId: "bot-history-legacy",
                observedAt: null,
                body: {
                  kind: "message",
                  role: "user",
                  blocks: [{ type: "text", text: "Legacy message" }],
                },
              },
              {
                itemId: "bot-history-agent-mail",
                body: {
                  kind: "message",
                  role: "user",
                  from: "another-agent",
                  blocks: [{ type: "text", text: "Sent by a different Agent" }],
                },
              },
            ],
            queuedMessages: [
              queueEntry,
              {
                ...queueEntry,
                messageId: "agent-mail",
                body: { ...queueEntry.body, from: "another-agent" },
              },
            ],
            queuePause: { reason: "stopped" },
          },
        };
      }
      return { ok: true };
    },
    paired: {
      async call(method, params) {
        if (method === "bots.list")
          return { botsEnabled: true, bots: [bot, hiddenBot] };
        assert.equal(method, "bots.chat.open");
        assert.deepEqual(params, { botId: bot.id });
        return { sessionId: bot.chatSessionId };
      },
      close() {},
    },
  });
  t.after(() => orca.close());
  const grant = orca.access("viewer", "granted");
  const other = orca.access("viewer", "other");
  const catalog = await orca.catalog(grant);
  assert.deepEqual(catalog.bots, [
    {
      id: bot.id,
      name: bot.name,
      agent: "codex",
      paused: false,
      avatar: null,
    },
  ]);
  // Group settings use the same scoped management target without opening a DM.
  const owner = orca.access("owner", "granted");
  const [editable] = (await orca.catalog(owner)).bots;
  assert.equal(editable.settingsKey, (await orca.botDirectory(owner)).bots[0].key);
  assert.deepEqual(editable.defaults, { model: "agent-model", effort: "high" });
  assert.match(editable.settingsKey, /^[a-f0-9]{32}$/);
  await assert.rejects(
    orca.handle(grant, "/bots/" + editable.settingsKey + "/bot-profile", "POST", { name: "Denied" }),
    { status: 403 },
  );
  const [conversation] = catalog.conversations;
  assert.equal(conversation.kind, "bot");
  assert.doesNotMatch(JSON.stringify(catalog), /bot-(allowed|hidden)-home/);
  const endpoint = "/bot/" + conversation.id;
  await assert.rejects(orca.handle(other, endpoint, "GET", {}), {
    status: 403,
  });
  await assert.rejects(
    orca.handle(grant, "/bot", "POST", { botId: hiddenBot.id }),
    { status: 403 },
  );
  assert.deepEqual(
    await orca.handle(grant, "/bot", "POST", { botId: bot.id }),
    {
      kind: "bot",
      id: conversation.id,
    },
  );
  await assert.rejects(
    orca.handle(grant, endpoint + "/bot-profile", "GET", {}),
    {
      status: 403,
    },
  );
  const room = await orca.handle(grant, endpoint, "GET", {});
  assert.deepEqual(room.queued, [
    {
      id: queueEntry.messageId,
      text: "Visible draft",
      paused: false,
      steering: false,
    },
  ]);
  assert.equal(room.queuePaused, true);
  assert.equal(room.messages[0].createdAt, "2026-11-28T01:04:33.000Z");
  assert.equal(room.messages[1].createdAt, undefined);
  assert.equal(room.messages[1].recallable, undefined);
  assert.equal(room.messages[2].recallable, false);
  assert.equal(typeof room.goalRevision, "string");
  const goalEndpoint = endpoint + "/goal";
  const readGoal = () => orca.handle(grant, goalEndpoint, "GET", {});
  const changeGoal = (change, index = 1) =>
    orca.handle(grant, goalEndpoint, "POST", {
      requestId: "1795959638197-" + String(index).padStart(32, "0"),
      change,
    });
  await assert.rejects(orca.handle(other, goalEndpoint, "GET", {}), {
    status: 403,
  });
  await assert.rejects(
    orca.handle(other, goalEndpoint, "POST", {
      requestId: request,
      change: { kind: "clear" },
    }),
    { status: 403 },
  );
  assert.deepEqual(await readGoal(), { supported: true, goal: null });
  for (const [index, change] of [
    { kind: "set", objective: "Bot goal" },
    { kind: "status", status: "paused" },
    { kind: "status", status: "active" },
    { kind: "clear" },
  ].entries()) {
    assert.deepEqual(await changeGoal(change, index + 1), { accepted: true });
    assert.equal(
      (await readGoal()).goal?.status,
      change.kind === "clear" ? undefined : change.status || "active",
    );
  }
  await orca.handle(grant, endpoint + "/send", "POST", {
    requestId: request,
    text: "Test",
    delivery: "queue",
  });
  assert.equal(calls.at(-1)[1].delivery, "queue-if-active");
  await orca.handle(grant, endpoint + "/send", "POST", {
    requestId: request,
    text: "Test",
    delivery: "steer",
  });
  assert.equal(calls.at(-1)[1].delivery, undefined);
  assert.deepEqual(
    await orca.handle(grant, endpoint + "/queue-remove", "POST", {
      requestId: request,
      messageId: "agent-mail",
    }),
    { accepted: false },
  );
  await orca.handle(grant, endpoint + "/queue-send", "POST", {
    requestId: request,
    messageId: queueEntry.messageId,
  });
  assert.equal(calls.at(-1)[0], "agentSession.queuedMessageSend");
  assert.equal(calls.at(-1)[1].messageId, queueEntry.messageId);
  await orca.handle(grant, endpoint + "/queue-resume", "POST", {
    requestId: request,
  });
  assert.equal(calls.at(-1)[0], "agentSession.queuedMessagesResume");
  capabilities = [];
  await orca.handle(grant, endpoint + "/send", "POST", {
    requestId: request,
    text: "Fallback",
    delivery: "queue",
  });
  assert.equal(calls.at(-1)[1].delivery, undefined);
  await assert.rejects(
    orca.handle(grant, endpoint + "/queue-resume", "POST", {
      requestId: request,
    }),
    { status: 409 },
  );
  bot.agent = "claude";
  assert.equal((await orca.handle(grant, endpoint, "GET", {})).goalRevision, undefined);
  assert.deepEqual(await readGoal(), { supported: false, goal: null });
  await assert.rejects(changeGoal({ kind: "clear" }, 5), {
    code: "orca_goal_unsupported",
  });
  bot.agent = "codex";
  replaceHomeOnHistory = true;
  await assert.rejects(changeGoal({ kind: "clear" }, 6), { status: 403 });
  await assert.rejects(readGoal(), { status: 403 });
  assert.equal(calls.filter(([method]) => method === "agentSession.threadGoal").length, 4);
});

test("Orca scopes resources by workspace and local project, persists created sessions and fences cancellation to the active turn", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "orca-chats-"));
  const statePath = path.join(directory, "rooms.sqlite");
  let nativeSession,
    turnId = "active-turn-1",
    created = 0;
  const calls = [];
  async function rpc(method, params) {
    calls.push([method, params]);
    switch (method) {
      case "status.get":
        return {
          runtimeProtocolVersion: 3,
          appVersion: "1.4.282",
          capabilities: [],
        };
      case "project.list":
        return { projects: [project, { id: "private-other-project" }] };
      case "worktree.list":
        return {
          worktrees: [
            tree,
            { ...tree, hostId: "ssh:remote" },
            { ...tree, projectId: "private-other-project" },
          ],
        };
      case "agentSession.agents":
        return { agents: [{ agent: "codex" }, { agent: "claude" }] };
      case "preflight.installedAgents":
        return {
          agents: ["codex", "claude"],
          settings: { disabledTuiAgents: ["claude"] },
        };
      case "agent.list":
        return {
          agents: [
            {
              hostId: "local",
              kind: "chat",
              agent: "codex",
              orcaSessionId: "foreign-session",
              worktreeId: "elsewhere",
            },
          ],
        };
      case "agentSession.create":
        created++;
        nativeSession = params.envelope.sessionId;
        return { ok: true, value: { sessionId: nativeSession } };
      case "agentSession.history":
        return {
          ok: true,
          page: {
            sessionId: nativeSession,
            fence: 2,
            working: true,
            latestTurn: { turn: { turnId, state: "running" } },
            items: [
              {
                itemId: "reply-specific-id",
                observedAt: Date.parse("2026-11-29T16:02:01.000Z"),
                body: {
                  role: "assistant",
                  kind: "message",
                  blocks: [
                    { type: "text", text: "Visible" },
                    { type: "image-ref", path: "/private/image" },
                  ],
                },
              },
            ],
          },
        };
      case "agentSession.send":
      case "agentSession.cancel":
        return { ok: true };
      default:
        assert.fail(method);
    }
  }
  let orca = new OrcaChat({ rpc, statePath, grants: [scope] });
  const grant = orca.access(scope.userId, scope.workspaceId);
  assert.equal(orca.access("foreign", scope.workspaceId), undefined);
  assert.equal(orca.access(scope.userId, "foreign"), undefined);
  const catalog = await orca.catalog(grant);
  assert.equal(catalog.worktrees.length, 1);
  assert.deepEqual(catalog.agents, ["codex"]);
  assert.equal(catalog.conversations.length, 0);
  assert.doesNotMatch(
    JSON.stringify(catalog),
    /\/private|private-other-project/,
  );
  await assert.rejects(
    orca.createDirect(grant, {
      worktree: "foreign",
      agent: "codex",
      requestId: request,
    }),
    { status: 403 },
  );
  const worktree = catalog.worktrees[0].key;
  const input = { worktree, agent: "codex", requestId: request };
  const room = await orca.createDirect(grant, input);
  const endpoint = "/direct/" + room.id;
  orca.close();
  orca = new OrcaChat({ rpc, statePath, grants: [scope] });
  t.after(() => orca.close());
  t.after(() => rm(directory, { recursive: true, force: true }));
  assert.deepEqual(await orca.createDirect(grant, input), room);
  assert.equal(created, 1);
  await assert.rejects(
    orca.createDirect(grant, { ...input, agent: "claude" }),
    { status: 400 },
  );
  const session = await orca.handle(grant, endpoint, "GET", {});
  assert.deepEqual(session.messages, [
    {
      id: "reply-specific-id",
      role: "assistant",
      author: "codex",
      text: "Visible",
      createdAt: "2026-11-29T16:02:01.000Z",
    },
  ]);
  const previousPage = await orca.handle(grant, endpoint, "GET", {}, "test-epoch:100");
  assert.equal(previousPage.messages[0].createdAt, session.messages[0].createdAt);
  assert.deepEqual(calls.at(-1)[1].cursor, {
    epoch: "test-epoch",
    sequence: 100,
  });
  assert.equal(calls.at(-1)[1].direction, "before");
  await assert.rejects(
    orca.handle(grant, endpoint, "GET", {}, "../../secret"),
    { status: 400 },
  );
  const outgoing = { requestId: request, text: "Native request" };
  await orca.handle(grant, endpoint + "/send", "POST", outgoing);
  const first = calls.at(-1)[1];
  await orca.handle(grant, endpoint + "/send", "POST", outgoing);
  assert.deepEqual(calls.at(-1)[1], first);
  assert.equal(first.envelope.expectedRuntimeFence, 2);
  turnId = "active-turn-2";
  assert.deepEqual(
    await orca.handle(grant, endpoint + "/stop", "POST", {
      requestId: request,
      stopToken: session.stopToken,
    }),
    { accepted: false },
  );
  assert.equal(calls.at(-1)[0], "agentSession.history");
  const updated = await orca.handle(grant, endpoint, "GET", {});
  assert.deepEqual(
    await orca.handle(grant, endpoint + "/stop", "POST", {
      requestId: request,
      stopToken: updated.stopToken,
    }),
    { accepted: true },
  );
  assert.equal(calls.at(-1)[1].turnId, turnId);
  const revoked = { ...grant, projectIds: new Set() };
  await assert.rejects(orca.handle(revoked, endpoint, "GET", {}), {
    status: 403,
  });
});

test(
  "Orca transport talks only to a private same-user socket and marks a sent drop as uncertain",
  async (t) => {
    const directory = await mkdtemp(path.join(tmpdir(), "orca-rpc-"));
    const windows = process.platform === "win32";
    const endpoint = windows
      ? String.raw`\\.\pipe\orca-${process.pid}-fixt`
      : path.join(directory, "socket");
    const metadata = path.join(directory, "runtime.json");
    let writes = 0;
    const server = createServer((socket) => {
      socket.once("data", (data) => {
        writes++;
        const request = JSON.parse(data.toString());
        assert.equal(request.authToken, "token-for-fixture");
        if (request.method === "status.get") {
          socket.end(
            JSON.stringify({
              id: request.id,
              ok: true,
              result: { ready: true },
              _meta: { runtimeId: "fixture" },
            }) + "\n",
          );
        } else socket.destroy();
      });
    });
    await new Promise((resolve) => server.listen(endpoint, resolve));
    t.after(async () => {
      await new Promise((resolve) => server.close(resolve));
      await rm(directory, { recursive: true, force: true });
    });
    await writeFile(
      metadata,
      JSON.stringify({
        authToken: "token-for-fixture",
        runtimeId: "fixture",
        pid: process.pid,
        transports: [{ kind: windows ? "named-pipe" : "unix", endpoint }],
      }),
      { mode: 0o600 },
    );
    const rpc = orcaTransport(metadata);
    assert.deepEqual(await rpc("status.get"), { ready: true });
    await assert.rejects(rpc("agentSession.send", {}, { mutation: true }), {
      status: 503,
      outcome: "uncertain",
    });
    if (windows) {
      await writeFile(metadata, JSON.stringify({
        authToken: "token-for-fixture",
        runtimeId: "fixture",
        pid: process.pid + 1,
        transports: [{ kind: "named-pipe", endpoint }],
      }));
    } else await chmod(directory, 0o755);
    await assert.rejects(rpc("status.get"), {
      status: 503,
      outcome: "not_submitted",
    });
    assert.equal(writes, 2);
    if (!windows) await chmod(directory, 0o700);
  },
);

test("Orca bot creation persists its receipt, grants only the creating scope, and never retries an unknown native mutation", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "orca-bot-create-"));
  const statePath = path.join(dir, "bots.sqlite");
  const bot = {
    id: "11111111-20ea-4cac-b381-d37d6ab22222",
    name: "Test bot",
    agent: "codex",
    hostId: "local",
    chatSessionId: "bot-home-test",
  };
  const grants = [
    { ...scope, createBots: true },
    { ...scope, userId: "other", createBots: true },
    { ...scope, userId: "readonly" },
  ];
  const bots = [];
  let creates = 0;
  let opens = 0;
  const paired = {
    close() {},
    async call(method, params) {
      if (method === "bots.list") return { botsEnabled: true, bots };
      if (method === "bots.agentChoices") return { agents: ["codex"] };
      if (method === "bots.chat.open") {
        opens++;
        assert.equal(params.botId, bot.id);
        return { sessionId: bot.chatSessionId };
      }
      assert.equal(method, "bots.create");
      creates++;
      if (params.name === "Unknown outcome")
        throw Error("transport interrupted");
      assert.deepEqual(params, {
        name: bot.name,
        agent: "codex",
        seed: { purpose: "Review patches", does: "Cite file and line" },
      });
      bots.push(bot);
      return { bot };
    },
  };
  const make = () =>
    new OrcaChat({
      statePath,
      grants,
      paired,
      rpc: async () => ({ runtimeId: "host" }),
    });
  let chat = make();
  t.after(() => chat.close());
  t.after(() => rm(dir, { recursive: true, force: true }));
  const create = (input, user = scope.userId) =>
    chat.handle(
      chat.access(user, scope.workspaceId),
      "/bot-create",
      "POST",
      input,
      null,
    );
  const input = {
    requestId: "dec00000-0000-4000-8000-000000000003",
    name: bot.name,
    purpose: "Review patches",
    instructions: "Cite file and line",
    agent: "codex",
  };
  await assert.rejects(create(input, "readonly"), { status: 403 });
  await assert.rejects(create({ ...input, agent: "unsupported" }), {
    status: 400,
  });
  const manage = () =>
    chat.handle(
      chat.access(scope.userId, scope.workspaceId),
      "/bots",
      "POST",
      input,
    );
  const created = await manage();
  const directory = await chat.handle(
    chat.access(scope.userId, scope.workspaceId),
    "/bots",
    "GET",
    {},
  );
  assert.equal(created.key, directory.bots[0].key);
  assert.equal(directory.bots[0].canManage, true);
  assert.deepEqual(await manage(), created);
  assert.equal(opens, 0);
  const result = await create(input);
  assert.equal(result.kind, "bot");
  assert.equal(creates, 1);
  assert.deepEqual(await create(input), result);
  await assert.rejects(create({ ...input, purpose: "Changed" }), {
    status: 400,
  });
  assert.ok(!chat.access("other", scope.workspaceId).botIds.has(bot.id));
  chat.close();
  chat = make();
  const owner = chat.access(scope.userId, scope.workspaceId);
  assert.ok(owner.botIds.has(bot.id) && owner.manageBotIds.has(bot.id));
  assert.deepEqual(await create(input), result);
  assert.equal(creates, 1);
  const unknown = {
    ...input,
    name: "Unknown outcome",
    requestId: "22222222-8744-4d55-8bf2-d4118af9d66a",
  };
  await assert.rejects(create(unknown), { code: "orca_bot_creation_pending" });
  await assert.rejects(create(unknown), { code: "orca_bot_creation_pending" });
  assert.equal(creates, 2);
});

test("Orca direct archive persists per account and workspace and restores existing history", async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), "orca-archive-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const statePath = path.join(folder, "orca.sqlite");
  const other = { ...scope, userId: "other-reader" };
  const anotherWorkspace = { ...scope, workspaceId: "other-workspace" };
  const denied = { ...scope, userId: "no-project-access", projectIds: [] };
  const sessionId = "archive-test-session";
  let sent = 0;
  const history = {
    ok: true,
    page: {
      sessionId,
      fence: 1,
      items: [{
        itemId: "existing-reply",
        body: {
          kind: "message",
          role: "assistant",
          blocks: [{ type: "text", text: "Existing reply" }],
        },
      }],
    },
  };
  async function rpc(method) {
    switch (method) {
      case "status.get":
        return { runtimeProtocolVersion: 3, capabilities: [] };
      case "project.list":
        return { projects: [project] };
      case "worktree.list":
        return { worktrees: [tree] };
      case "agent.list":
        return { agents: [{
          kind: "chat", hostId: "local", agent: "codex",
          orcaSessionId: sessionId, worktreeId: tree.id,
        }] };
      case "agentSession.agents":
        return { agents: [{ agent: "codex" }] };
      case "preflight.installedAgents":
        return { agents: ["codex"] };
      case "agentSession.history":
        return history;
      case "agentSession.send":
        sent++;
        return { ok: true };
      default:
        assert.fail(method);
    }
  }
  const open = () => new OrcaChat({ statePath, grants: [scope, other, anotherWorkspace, denied], rpc });
  const grant = (chat, owner = scope) => chat.access(owner.userId, owner.workspaceId);

  const chat = open();
  let room;
  try {
    const first = (await chat.catalog(grant(chat))).conversations[0];
    assert.equal(first.archived, false);
    room = "/direct/" + first.id;
    await assert.rejects(chat.handle(grant(chat), room + "/archive", "POST", { archived: "true" }), { status: 400 });
    await assert.rejects(chat.handle(grant(chat, denied), room + "/archive", "POST", { archived: true }), { status: 403 });
    await assert.rejects(chat.handle(grant(chat), "/bot/" + first.id + "/archive", "POST", { archived: true }), { status: 404 });
    await assert.rejects(
      chat.handle(grant(chat), room + "/archive", "POST", { archived: true }, undefined, () => {
        throw Object.assign(Error("Session changed"), { status: 409 });
      }),
      { status: 409 },
    );
    assert.equal((await chat.handle(grant(chat), room, "GET", {})).archived, false);
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.deepEqual(await chat.handle(grant(chat), room + "/archive", "POST", { archived: true }), { archived: true });
    }
    assert.equal((await chat.catalog(grant(chat, other))).conversations[0].archived, false);
    assert.equal((await chat.catalog(grant(chat, anotherWorkspace))).conversations[0].archived, false);
    await assert.rejects(chat.handle(grant(chat), room + "/send", "POST", { text: "send", requestId: request }), { code: "orca_archived" });
    assert.equal(sent, 0);
  } finally {
    chat.close();
  }

  const reopened = open();
  try {
    assert.equal((await reopened.catalog(grant(reopened))).conversations[0].archived, true);
    const archivedRoom = await reopened.handle(grant(reopened), room, "GET", {});
    assert.equal(archivedRoom.archived, true);
    assert.equal(archivedRoom.messages[0].text, "Existing reply");
    assert.deepEqual(await reopened.handle(grant(reopened), room + "/archive", "POST", { archived: false }), { archived: false });
    const restored = await reopened.handle(grant(reopened), room, "GET", {});
    assert.equal(restored.archived, false);
    assert.deepEqual(restored.messages, archivedRoom.messages);
  } finally {
    reopened.close();
  }
});

test("Codex goals use the native journal and fenced RPC, including unsupported and inaccessible sessions", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "orca-goals-"));
  const sessionId = "native-goal-session";
  const operations = [];
  let goal = { objective: "Goal outside the loaded page", status: "active", privateField: "omit" };
  let supported = true;
  let items = [];
  let loseReceipt = false;
  const denied = { ...scope, workspaceId: "ungranted-project", projectIds: [] };
  async function rpc(method, params) {
    switch (method) {
      case "status.get": return { runtimeProtocolVersion: 3, capabilities: [] };
      case "project.list": return { projects: [project] };
      case "worktree.list": return { worktrees: [tree] };
      case "agentSession.agents": return { agents: [{ agent: "codex" }] };
      case "preflight.installedAgents": return { agents: ["codex"] };
      case "agent.list": return { agents: [{ hostId: "local", kind: "chat", agent: "codex", orcaSessionId: sessionId, worktreeId: tree.id }] };
      case "agentSession.options":
        assert.equal(params.sessionId, sessionId);
        return supported ? { threadGoal: { current: goal } } : { reportedThreadGoal: { current: goal } };
      case "agentSession.history":
        return { ok: true, page: { sessionId, fence: 7, epoch: "native-epoch", items } };
      case "agentSession.threadGoal": {
        operations.push(params);
        const { change } = params;
        if (change.kind === "set") goal = { objective: change.objective, status: "active" };
        if (change.kind === "status") goal = { ...goal, status: change.status };
        if (change.kind === "clear") goal = null;
        return { ok: true, value: loseReceipt ? {} : { change: change.kind } };
      }
      default: assert.fail(method);
    }
  }
  const chat = new OrcaChat({ rpc, statePath: path.join(directory, "goals.sqlite"), grants: [scope, denied] });
  t.after(async () => {
    chat.close();
    await rm(directory, { recursive: true, force: true });
  });
  const grant = chat.access(scope.userId, scope.workspaceId);
  const [{ id }] = (await chat.catalog(grant)).conversations;
  const endpoint = "/direct/" + id;
  const read = () => chat.handle(grant, endpoint + "/goal", "GET", {});
  const change = (operation, index = 1, assertCurrent) =>
    chat.handle(grant, endpoint + "/goal", "POST", {
      requestId: "1795959638197-" + index.toString(16).padStart(32, "0"),
      change: operation,
    }, undefined, assertCurrent);
  assert.deepEqual(await read(), { supported: true, goal: { objective: "Goal outside the loaded page", status: "active" } });
  assert.equal((await chat.handle(grant, endpoint, "GET", {})).goalRevision, "native-epoch::");
  items = [{ sequence: 83, revision: 1, body: { kind: "status", threadGoal: { state: "cleared" } } }];
  assert.equal((await chat.handle(grant, endpoint, "GET", {})).goalRevision, "native-epoch:83:1");
  for (const invalid of [{ kind: "set", objective: " " }, { kind: "set", objective: "A".repeat(4001) }, { kind: "status", status: "complete" }])
    await assert.rejects(change(invalid), { status: 400 });
  await assert.rejects(chat.handle(chat.access(denied.userId, denied.workspaceId), endpoint + "/goal", "GET", {}), { status: 403 });
  await assert.rejects(
    chat.handle(grant, "/group/" + id + "/goal", "GET", {}),
    { status: 404 },
  );
  await assert.rejects(change({ kind: "clear" }, 1, () => { throw Object.assign(Error("Session changed"), { status: 409 }); }), { status: 409 });
  supported = false;
  assert.deepEqual(await read(), { supported: false, goal: null });
  await assert.rejects(change({ kind: "clear" }), { code: "orca_goal_unsupported" });
  supported = true;
  assert.equal(operations.length, 0);
  for (const [index, action] of [
    { kind: "set", objective: "  Deliver a table.  " },
    { kind: "status", status: "paused" },
    { kind: "status", status: "active" },
  ].entries()) {
    assert.deepEqual(await change(action, index + 1), { accepted: true });
    assert.equal((await read()).goal.status, action.status || "active");
  }
  assert.deepEqual(operations[0].change, { kind: "set", objective: "Deliver a table." });
  assert.equal(operations[0].envelope.expectedRuntimeFence, 7);
  assert.equal(operations[0].envelope.sessionId, sessionId);
  assert.match(operations[0].envelope.payloadFingerprint, /^[a-f0-9]{64}$/);
  loseReceipt = true;
  await assert.rejects(change({ kind: "clear" }, 4), { outcome: "uncertain" });
  assert.deepEqual(await read(), { supported: true, goal: null });
  loseReceipt = false;
  await change({ kind: "clear" }, 4);
  assert.deepEqual(operations.at(-1), operations.at(-2));
  await chat.handle(grant, endpoint + "/archive", "POST", { archived: true });
  assert.deepEqual(await read(), { supported: true, goal: null });
  await assert.rejects(change({ kind: "set", objective: "Archived" }, 5), { code: "orca_archived" });
});

test("Orca directory manages scoped Bots without creating or depending on a chat", async (t) => {
  const bot = {
    id: "dec00000-0000-4000-8000-000000000006",
    name: "Review",
    agent: "codex",
    folderWorkspaceId: "private-folder",
  };
  const chat = new OrcaChat({
    grants: [
      { ...scope, botIds: [bot.id], manageBotIds: [bot.id], createBots: true },
      { ...scope, userId: "viewer", botIds: [bot.id] },
      { ...scope, userId: "other" },
    ],
    async rpc(method) {
      if (method === "status.get") return { runtimeId: "host" };
      assert.equal(method, "agentSession.modelCatalog");
      return { models: [{ id: "test-model" }] };
    },
    paired: {
      close() {},
      async call(method, params) {
        if (method === "bots.list")
          return {
            botsEnabled: true,
            bots: [bot, { id: "other", name: "Hidden" }],
          };
        if (method === "bots.agentChoices") return { agents: ["codex"] };
        assert.equal(method, "bots.update");
        assert.equal(params.botId, bot.id);
        Object.assign(bot, params.updates);
        return { bot };
      },
    },
  });
  t.after(() => chat.close());
  const owner = chat.access(scope.userId, scope.workspaceId);
  const viewer = chat.access("viewer", scope.workspaceId);
  const other = chat.access("other", scope.workspaceId);
  const list = (grant) => chat.handle(grant, "/bots", "GET", {});
  const { bots, agents } = await list(owner);
  assert.deepEqual(agents, ["codex"]);
  assert.equal(bots.length, 1);
  assert.equal(bots[0].canManage, true);
  assert.equal(bots[0].folderWorkspaceId, undefined);
  assert.deepEqual((await list(viewer)).agents, []);
  assert.equal((await list(viewer)).bots[0].canManage, false);
  const endpoint = "/bots/" + bots[0].key;
  const profile = endpoint + "/bot-profile";
  for (const grant of [viewer, other]) {
    await assert.rejects(chat.handle(grant, profile, "GET", {}), {
      status: 403,
    });
    await assert.rejects(
      chat.handle(grant, profile, "POST", { name: "Denied" }),
      { status: 403 },
    );
  }
  await assert.rejects(chat.handle(owner, endpoint + "/send", "POST", {}), {
    status: 404,
  });
  assert.equal(
    (await chat.handle(owner, profile, "GET", {})).bot.name,
    "Review",
  );
  const { models } = await chat.handle(
    owner,
    endpoint + "/bot-models",
    "POST",
    { agent: "codex" },
  );
  assert.equal(models[0].id, "test-model");
  await chat.handle(owner, profile, "POST", { name: "Updated", paused: true });
  bot.chatSessionId = request;
  const updated = await list(owner);
  assert.equal(updated.bots[0].key, bots[0].key);
  assert.equal(updated.bots[0].chatSessionId, undefined);
  assert.equal(updated.bots[0].paused, true);
  assert.equal(
    (await chat.handle(owner, profile, "GET", {})).bot.name,
    "Updated",
  );
});
