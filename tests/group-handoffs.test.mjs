import test from "node:test";
import assert from "node:assert/strict";
import {
  handoffMentions,
  replyHandoffMentions,
} from "../server/group-handoffs.mjs";
const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  mention = `[@Bob](mention://agent/${id})`;
test("handoff parser accepts explicit transfer lines with tasks and deduplicates", () => {
  assert.deepEqual(
    handoffMentions(
      "转交：" + mention + " do work\nHandoff: " + mention + " do more",
    ),
    [id],
  );
  assert.deepEqual(
    handoffMentions(
      `\`\`\`md\n${mention}\n\`\`\`\n> ${mention}\n\`${mention}\`\n\\${mention}\n@Bob\n[x](mention://agent/${id})\n[@bad](mention://agent/a)`,
    ),
    [],
  );
});

test("ordinary mentions and incomplete or quoted transfers never invoke work", () => {
  for (const text of [
    `谢谢 ${mention}，无需执行任何任务。`,
    `${mention} do work`,
    `转交：${mention}`,
    `转交：${mention}   `,
    `例如转交：${mention} do work`,
    `> 转交：${mention} do work`,
    `\`转交：${mention} do work\``,
    `\`\`\`md\n转交：${mention} do work\n\`\`\``,
    `转交：\\${mention} do work`,
  ])
    assert.deepEqual(handoffMentions(text), [], text);
  assert.deepEqual(
    handoffMentions(`处理完毕。\n转交：${mention} 检查测试结果并报告。`),
    [id],
  );
});

test("reply mentions target exact and unambiguous group names, preserving structured mentions", () => {
  const reviewer = "11111111-1111-4111-8111-111111111111";
  const members = [
    { id, name: "Bob" },
    { id: reviewer, name: "Bob Review" },
    { id: "another", name: "Alex" },
    { id: "ambiguous", name: "Alex" },
    { id: "chinese", name: "审阅员" },
  ];
  assert.deepEqual(
    replyHandoffMentions(
      "@BOB Review, please review. @Bob Review. @Alex @Bobby @审阅员，核对 @everyone",
      members,
    ),
    [reviewer, "chinese"],
  );
  assert.deepEqual(
    replyHandoffMentions(
      "转交：" + mention + " Check test results. @Bob",
      members,
    ),
    [id],
  );
});

test("reply mentions skip code, quotes, hyperlinks, email addresses and escaped mentions", () => {
  const body = [
    "    @Bob",
    "",
    "> @Bob",
    "> " + mention,
    "",
    "```ts",
    "@Bob",
    "```",
    "",
    "Use `@Bob`, “@Bob”, 「" + mention + "」, \\@Bob or setup@Bob.",
    "",
    "[@Bob](https://example.invalid) [docs](https://example.invalid/@Bob)",
    "<quoted_room_history>",
    "@Bob",
    "</quoted_room_history>",
  ].join("\n");
  assert.deepEqual(replyHandoffMentions(body, [{ id, name: "Bob" }]), []);
});
