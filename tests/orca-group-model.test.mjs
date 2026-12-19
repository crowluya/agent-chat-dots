import assert from "node:assert/strict";
import test from "node:test";
import { IssueGroups } from "../server/issue-groups.mjs";
import { OrcaChat } from "../server/providers/orca/chat.mjs";
import { OrcaGroupBridge } from "../server/providers/orca/group-bridge.mjs";

const next = { model: "new", effort: "high" };
const old = { model: "old", effort: "medium" };

async function setup(t) {
  const bot = {
    id: "bot-1",
    name: "Review",
    agent: "codex",
    chatSessionId: "bot-home",
  };
  const member = { botId: bot.id, sessionId: "bot-group-member-review" };
  const room = { id: "native", hostId: "local", members: [member] };
  const mixed = {
    id: "11111111-2222-4444-8888-555555555555",
    members: [{ source: "orca", native_id: bot.id }],
  };
  const current = { ...old };
  const calls = [];
  const chat = new OrcaChat({
    grants: [
      {
        userId: "user",
        workspaceId: "workspace",
        botIds: [bot.id],
        manageBotIds: [bot.id],
        groupIds: [room.id],
      },
    ],
    paired: {
      close() {},
      async call(method, params) {
        if (method === "bots.list") return { botsEnabled: true, bots: [bot] };
        if (method === "bots.groups.list") return { groups: [room] };
        if (method === "bots.groups.read") {
          assert.equal(params.groupId, room.id);
          return { group: room };
        }
        assert.equal(method, "bots.update");
        assert.equal(params.botId, bot.id);
        calls.push("defaults");
        Object.assign(bot, params.updates);
        return { bot };
      },
    },
    async rpc(method, params) {
      if (method === "status.get") return { runtimeId: "host" };
      assert.equal(
        params.sessionId ?? params.envelope.sessionId,
        member.sessionId,
      );
      if (method === "agentSession.options")
        return {
          current: { ...current },
          models: ["old", "new"].map((id) => ({
            id,
            efforts: [{ value: "high" }, { value: "medium" }],
          })),
        };
      if (method === "agentSession.history")
        return {
          ok: true,
          page: { sessionId: member.sessionId, fence: calls.length },
        };
      assert.equal(method, "agentSession.setOption");
      assert.equal(params.envelope.expectedRuntimeFence, calls.length);
      calls.push(params.key);
      if (params.key === "model") current.effort = "medium";
      current[params.key] = params.value;
      return { ok: true };
    },
  });
  const grant = chat.access("user", "workspace");
  const { key } = (await chat.botDirectory(grant)).bots[0];
  const conversations = new IssueGroups({
    file: ":memory:",
    interval: 0,
    orcaGroups: new OrcaGroupBridge(chat, { enabled: true }),
    getGroup: async (user, workspace, id) => {
      assert.deepEqual([user, workspace, id], ["user", "workspace", mixed.id]);
      return mixed;
    },
  });
  t.after(async () => {
    await conversations.close();
    chat.close();
  });
  const bind = () =>
    conversations.db
      .prepare(
        "INSERT INTO orca_group_bindings(room,bot_id,native_group_id,native_session_id,runtime_id) VALUES (?,?,?,?,?)",
      )
      .run(
        conversations.key("user", "workspace", mixed.id),
        bot.id,
        room.id,
        member.sessionId,
        "host",
      );
  const api = (groupContext, body = next, action = "bot-profile") =>
    chat.handle(
      grant,
      "/bots/" + key + "/" + action,
      "POST",
      { ...body, groupContext },
      undefined,
      undefined,
      (id, record) => conversations.orcaModelSession(grant, id, record),
    );
  return {
    api,
    chat,
    bot,
    current,
    calls,
    grant,
    bind,
    member,
    mixed,
    context: { kind: "mixed", id: mixed.id },
    native: { kind: "orca", id: chat.groups.groupAlias(room.id) },
  };
}

test("native group changes the existing member model then effort and verifies both", async (t) => {
  const { api, native, calls, current, bot } = await setup(t);
  const before = await api(native, { agent: "codex" }, "bot-models");
  assert.equal(before.model, old.model);
  assert.deepEqual((await api(native)).applied, next);
  assert.deepEqual(current, next);
  assert.deepEqual(bot.launch, { model: "new", options: { effort: "high" } });
  assert.deepEqual(calls, ["defaults", "model", "effort"]);
  await api(native, { model: "new", effort: "medium" });
  assert.deepEqual(calls.slice(3), ["defaults", "effort"]);
});

test("mixed group before first send only saves defaults, then can reapply them to a stale binding", async (t) => {
  const { api, context, calls, bind, current } = await setup(t);
  await api(context);
  assert.deepEqual(current, old);
  assert.deepEqual(calls, ["defaults"]);
  bind();
  assert.deepEqual((await api(context)).applied, next);
  assert.deepEqual(current, next);
  assert.deepEqual(calls, ["defaults", "defaults", "model", "effort"]);
});

test("denied membership, invalid models, injected session and rotated binding never mutate", async (t) => {
  const { api, native, context, grant, member, mixed, calls, bind } =
    await setup(t);
  await assert.rejects(api(native, { ...next, effort: "invalid" }), {
    status: 400,
  });
  await assert.rejects(api({ kind: "orca", id: "bot-home" }), { status: 400 });
  await assert.rejects(api({ ...native, id: "a".repeat(32) }), { status: 403 });
  bind();
  member.sessionId = "bot-group-member-rotated";
  await assert.rejects(api(context), { status: 409 });
  mixed.members = [];
  await assert.rejects(api(context), { status: 403 });
  member.botId = "other";
  await assert.rejects(api(native), { status: 403 });
  grant.manageBotIds.clear();
  await assert.rejects(api(native), { status: 403 });
  assert.deepEqual(calls, []);
});

test("successful RPC with a stale readback is not reported as applied", async (t) => {
  const { api, chat, native, calls } = await setup(t);
  const rpc = chat.rpc;
  chat.rpc = (method, params) =>
    method === "agentSession.setOption" ? { ok: true } : rpc(method, params);
  await assert.rejects(api(native), { code: "orca_group_model_unconfirmed" });
  assert.deepEqual(calls, ["defaults"]);
});

test("global Bot edits never write a group session", async (t) => {
  const { api, current, calls } = await setup(t);
  await api(undefined);
  assert.deepEqual(current, old);
  assert.deepEqual(calls, ["defaults"]);
});

test("switching models restores an explicit effort the new model reset", async (t) => {
  const { api, native, current, calls } = await setup(t);
  current.effort = next.effort;
  assert.deepEqual((await api(native)).applied, next);
  assert.deepEqual(calls, ["defaults", "model", "effort"]);
});

test("a refused effort change can be retried without replacing the session or resending the model", async (t) => {
  const { api, native, chat, current, calls } = await setup(t);
  const rpc = chat.rpc;
  chat.rpc = (method, params) =>
    method === "agentSession.setOption" && params.key === "effort"
      ? { ok: false }
      : rpc(method, params);
  await assert.rejects(api(native), { code: "orca_group_model_unconfirmed" });
  assert.deepEqual(current, { model: next.model, effort: old.effort });
  chat.rpc = rpc;
  assert.deepEqual((await api(native)).applied, next);
  assert.deepEqual(calls, ["defaults", "model", "defaults", "effort"]);
});
