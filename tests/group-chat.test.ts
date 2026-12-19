import test from "node:test";
import assert from "node:assert/strict";
import {
  groupMessage,
  groupProject,
  groupRecipient,
  mentionedRecipient,
  WORKSPACE_PROJECT,
} from "../src/group-chat.ts";
import {
  decodeGroupMessage,
  conversationActivities,
} from "../src/chat-model.ts";
import type { Agent, Group, ChatSession, ChatMessage } from "../src/api.ts";
import { groupMentionTarget, memberFromKey } from "../src/group-members.ts";
const agents = [
  { id: "a", name: "Leader" },
  { id: "b", name: "Helper" },
  { id: "foreign", name: "Other" },
] as Agent[];
const group: Group = {
  id: "group",
  title: "Team",
  description: "Shared goal",
  captain_id: "a",
  agent_ids: ["a", "b"],
  project_ids: ["p", "q"],
  lanes: { "a:p": "one", "b:q": "two" },
  created_at: "2026-10-19T00:00:00Z",
  updated_at: "2026-10-19T00:00:00Z",
};
const sessions = [
  { id: "one", agent_id: "a", project_id: "p" },
  { id: "two", agent_id: "b", project_id: "q" },
] as ChatSession[];
const message = (
  id: string,
  session: string,
  role: "user" | "assistant",
  content: string,
) =>
  ({
    id,
    chat_session_id: session,
    role,
    content,
    created_at: `2026-10-19T00:00:${id.padStart(2, "0")}Z`,
  }) as ChatMessage;
const encode = (content: string, messages: ChatMessage[] = [], g = group) =>
  groupMessage({
    content,
    group: g,
    agents,
    projects: [],
    recipient: "b",
    project: "q",
    messages,
    sessions,
  });

test("group routing defaults to the captain and distinguishes workspace from default project", () => {
  assert.equal(groupRecipient(group, ""), "a");
  assert.equal(groupRecipient(group, "b"), "b");
  assert.equal(groupRecipient(group, "foreign"), "a");
  assert.equal(groupProject(group, ""), "p");
  assert.equal(groupProject(group, "q"), "q");
  assert.equal(groupProject(group, WORKSPACE_PROJECT), "");
  assert.equal(mentionedRecipient("@Helper 请回复", group, agents), "b");
  assert.equal(
    mentionedRecipient("请参考 @Helper 的意见", group, agents),
    null,
  );
  assert.equal(mentionedRecipient("@Other hello", group, agents), null);
  assert.equal(mentionedRecipient("@HelperExtra hello", group, agents), null);
  const duplicate = [...agents, { id: "a", name: "Helper" }] as Agent[];
  assert.throws(
    () => mentionedRecipient("@Helper hi", group, duplicate),
    /同名/,
  );
  assert.equal(mentionedRecipient("@Helper hi", group, duplicate, "b"), "b");
});

test("mixed routing recognizes Orca links and rejects an ambiguous plain-text mention", () => {
  const key = "orca:bot:dec00000-0000-4000-8000-000000000005";
  const mixed = {
    ...group,
    members: [...group.agent_ids.map(memberFromKey), memberFromKey(key)],
  };
  const roster = [...agents, { id: key, name: "Navigator" } as Agent];
  assert.equal(groupRecipient(mixed, key), key);
  assert.equal(groupRecipient(mixed, ""), "a");
  assert.equal(mentionedRecipient("@Navigator help", mixed, roster), key);
  const linked = `[@Navigator](${groupMentionTarget(key)}) help`;
  assert.equal(mentionedRecipient(linked, mixed, roster), key);
  roster[1] = { ...roster[1], name: "Navigator" };
  assert.throws(
    () => mentionedRecipient("@Navigator help", mixed, roster, "b"),
    /同名/,
  );
  assert.equal(mentionedRecipient(linked, mixed, roster, "b"), key);
});

test("shared history crosses group lanes while excluding private messages and recursive context", () => {
  const first = encode("Remember cedar-726");
  const result = decodeGroupMessage(
    encode("Continue", [
      message("1", "one", "user", first),
      message("2", "one", "assistant", "Saved cedar-726"),
      message("3", "foreign", "assistant", "PRIVATE SECRET"),
      message("4", "two", "user", "unscoped private text"),
    ]),
    group.id,
  );
  assert.equal(result.text, "Continue");
  assert.equal(result.context?.description, "Shared goal");
  assert.deepEqual(
    result.context?.history?.map((m) => [m.speaker, m.content]),
    [
      ["用户", "Remember cedar-726"],
      ["Leader", "Saved cedar-726"],
    ],
  );
  assert(
    !JSON.stringify(result.context?.history).includes(
      "agent-chat-group-context",
    ),
  );
  assert.equal(result.context?.recipient, "b");
  assert.deepEqual(
    decodeGroupMessage(
      encode("No history", [message("1", "one", "user", first)], {
        ...group,
        share_history: false,
      }),
      group.id,
    ).context?.history,
    [],
  );
});

test("shared history is bounded and clearly identifies truncation", () => {
  const rows = Array.from({ length: 20 }, (_, i) =>
    message(String(i), "one", "assistant", "x".repeat(5000)),
  );
  const context = decodeGroupMessage(encode("Next", rows), group.id).context!;
  assert.equal(context.history_truncated, true);
  assert(context.history!.length <= 12);
  assert(context.history!.every((m) => m.content.length <= 2000));
  assert(context.history!.reduce((n, m) => n + m.content.length, 0) <= 12000);
});

test("group pin/archive stays independent of native lanes and never duplicates them", () => {
  const lane = {
    ...sessions[0],
    status: "active",
    unread_count: 2,
    updated_at: group.updated_at,
    last_message: {
      content: encode("Hello"),
      role: "user",
      created_at: group.updated_at,
    },
  } as ChatSession;
  const pinned = { ...group, pinned: true };
  assert.equal(conversationActivities([lane], [pinned], [])[0].pinned, true);
  const archived = { ...pinned, status: "archived" as const };
  assert.deepEqual(conversationActivities([lane], [archived], []), []);
  assert.deepEqual(
    conversationActivities([lane], [archived], [], true).map((r) => [
      r.id,
      r.unread,
      r.summary,
    ]),
    [["group", 2, "Hello"]],
  );
});

test("rich mentions resolve the chosen member by ID anywhere in the message, including duplicate names", () => {
  const a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const members = [
    { id: a, name: "同名" },
    { id: b, name: "同名" },
  ] as Agent[];
  const g = { ...group, agent_ids: [a, b], captain_id: a };
  assert.equal(
    mentionedRecipient(
      `请让 [@同名](mention://agent/${b}) 完成测试`,
      g,
      members,
      a,
    ),
    b,
  );
  assert.equal(
    mentionedRecipient(
      `[@同名](mention://agent/${b}) 和 [@同名](mention://agent/${b})`,
      g,
      members,
    ),
    b,
  );
  assert.throws(
    () =>
      mentionedRecipient(
        `[@同名](mention://agent/${a}) [@同名](mention://agent/${b})`,
        g,
        members,
      ),
    /一位回应成员/,
  );
  assert.equal(
    mentionedRecipient(`[@陌生人](mention://agent/${b})`, group, members),
    null,
  );
});
