import assert from "node:assert/strict";
import test from "node:test";
import {
  applyOrcaRoomFrame,
  orcaGoalCommand,
  isOrcaRoomSnapshot,
  matchesOrcaSearch,
  mergeOrcaMessages,
  orcaPath,
  orcaRoute,
  orcaTarget,
  shouldAcceptOrcaSnapshot,
  type OrcaRoomSnapshot,
} from "../src/orca-chat-model.ts";
import {
  createChatSessionCache,
  rememberedChatPath,
} from "../src/chat-session-cache.ts";

const DIRECT_ID = "0831aca67d44787415e767d6c83e6fcd";
const GROUP_ID = "65f4d85c2f5c8a855897728fb1ef026a";

const sampleRoom: OrcaRoomSnapshot = {
  title: "Orca 协作群",
  revision: 3,
  working: false,
  needsAttention: false,
  messages: [
    { id: "u1", role: "user", author: "", text: "@Orca Assist hello" },
    { id: "a1", role: "assistant", author: "Orca Assist", text: "Hi!" },
  ],
};

test("orcaTarget parses direct, Bot and group routes and rejects invalid paths", () => {
  assert.deepEqual(orcaTarget(`/chat/orca/direct/${DIRECT_ID}?foo=1`), {
    kind: "direct",
    id: DIRECT_ID,
  });
  assert.deepEqual(orcaTarget(`/chat/orca/group/${GROUP_ID}`), {
    kind: "group",
    id: GROUP_ID,
  });
  assert.deepEqual(orcaTarget(`/chat/orca/bot/${DIRECT_ID}`), {
    kind: "bot",
    id: DIRECT_ID,
  });
  assert.equal(orcaTarget("/chat/orca/new"), undefined);
  assert.equal(orcaTarget("/chat/direct/12345"), undefined);
  assert.equal(
    orcaPath({ kind: "group", id: GROUP_ID }),
    `/chat/orca/group/${GROUP_ID}`,
  );
});

test("shouldAcceptOrcaSnapshot prevents empty frames or stale GET revisions from clearing already-read history", () => {
  assert.equal(isOrcaRoomSnapshot(sampleRoom), true);
  assert.equal(isOrcaRoomSnapshot({ title: "Broken" }), false);
  assert.equal(shouldAcceptOrcaSnapshot(undefined, sampleRoom, "get"), true);
  assert.equal(
    shouldAcceptOrcaSnapshot(
      sampleRoom,
      { ...sampleRoom, messages: [] },
      "sse",
    ),
    false,
  );
  assert.equal(
    shouldAcceptOrcaSnapshot(
      sampleRoom,
      { ...sampleRoom, messages: [] },
      "get",
    ),
    false,
  );
  assert.equal(
    shouldAcceptOrcaSnapshot(sampleRoom, { ...sampleRoom, revision: 2 }, "get"),
    false,
  );
  assert.equal(
    shouldAcceptOrcaSnapshot(
      sampleRoom,
      {
        ...sampleRoom,
        revision: 4,
        messages: [
          ...sampleRoom.messages,
          { id: "u2", role: "user", author: "", text: "Next" },
        ],
      },
      "sse",
    ),
    true,
  );
});

test("mergeOrcaMessages deduplicates pagination overlaps and preserves order", () => {
  const merged = mergeOrcaMessages(
    [
      { id: "m0", role: "user", author: "", text: "Old" },
      { id: "u1", role: "user", author: "", text: "Stale u1" },
    ],
    sampleRoom.messages,
  );
  assert.deepEqual(
    merged.map((m) => [m.id, m.text]),
    [
      ["m0", "Old"],
      ["u1", "@Orca Assist hello"],
      ["a1", "Hi!"],
    ],
  );
});

test("matchesOrcaSearch filters by title, project, and conversation kind", () => {
  const group = {
    kind: "group" as const,
    id: GROUP_ID,
    title: "测试",
    active: false,
  };
  const direct = {
    kind: "direct" as const,
    id: DIRECT_ID,
    title: "Chinese Greeting",
    project: "Agent Chat Sol",
    active: false,
  };
  assert.equal(matchesOrcaSearch(group, "群聊"), true);
  assert.equal(matchesOrcaSearch(group, "bot"), true);
  assert.equal(matchesOrcaSearch(group, "单聊"), false);
  assert.equal(matchesOrcaSearch(direct, "单聊"), true);
  assert.equal(matchesOrcaSearch(direct, "agent chat"), true);
  assert.equal(matchesOrcaSearch({ ...direct, kind: "bot" }, "bot 私聊"), true);
});

test("rememberedChatPath restores cached Orca direct and group routes", () => {
  const cache = createChatSessionCache();
  const target = { kind: "group" as const, id: GROUP_ID };
  cache.lastPath = orcaPath(target);
  assert.equal(rememberedChatPath(cache), "/chat");
  cache.orcaRooms.set(orcaRoute(target), sampleRoom);
  assert.equal(rememberedChatPath(cache), orcaPath(target));
});

test("Orca goal commands distinguish goal objectives and controls from ordinary messages", () => {
  assert.deepEqual(orcaGoalCommand("/goal"), { kind: "compose" });
  assert.deepEqual(orcaGoalCommand(" /goal 核对数据\n结果汇总  "), { kind: "set", objective: "核对数据\n结果汇总" });
  for (const [verb, command] of Object.entries({
    edit: { kind: "edit" },
    pause: { kind: "status", status: "paused" },
    resume: { kind: "status", status: "active" },
    clear: { kind: "clear" },
  })) assert.deepEqual(orcaGoalCommand("/GOAL " + verb), command);
  for (const text of ["/goals", "Type /goal please", "/goalpost", "普通消息"])
    assert.equal(orcaGoalCommand(text), undefined);
});

test("Orca's SSE deltas notify the room when the desktop goal changes", () => {
  const current = { ...sampleRoom, goalRevision: "epoch:2:1" };
  const next = applyOrcaRoomFrame(current, {
    type: "orca-delta",
    fields: { goalRevision: "epoch:4:1" },
    changes: [],
  });
  assert.equal(next?.goalRevision, "epoch:4:1");
  assert.deepEqual(next?.messages, current.messages);
});
