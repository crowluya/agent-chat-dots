import test from "node:test";
import assert from "node:assert/strict";
import {
  ChatAutocomplete,
  completionInput,
  completionSuffix,
} from "../server/chat-autocomplete.mjs";
const id = "33333333-3333-4333-8333-333333333333";
const input = {
  kind: "direct",
  id,
  prefix: "请你",
  history: [
    { role: "assistant", content: "修改完成。" },
    { role: "user", content: "验证后合并" },
  ],
};
const args = {
  user: "owner",
  workspace: "workspace",
  generation: "one",
  input,
};
const credentials = async (_p, u, w) =>
  u === "owner" && w === "workspace"
    ? { token: "secret-only-on-server" }
    : null;
test("completion input is bounded, plain and accepts only conversation roles", () => {
  assert.deepEqual(completionInput({ ...input, token: "ignored" }), input);
  for (const bad of [
    { ...input, history: [{ role: "system", content: "bad" }] },
    { ...input, prefix: "x".repeat(4001) },
    { ...input, history: Array(13).fill(input.history[0]) },
    { ...input, id: "other" },
  ])
    assert.throws(() => completionInput(bad), { status: 400 });
  assert.equal(completionSuffix("请你检查后合并", "请你"), "检查后合并");
  assert.equal(completionSuffix("```shell\nrm -rf /\n```", ""), "");
  assert.equal(completionSuffix("x".repeat(181), ""), "");
  assert.equal(
    completionSuffix(" check the tests", "Please"),
    " check the tests",
  );
  assert.equal(completionSuffix("   ", ""), "");
});
test("completion sends only bounded supplied context, a fixed host/model and never leaks provider credentials", async () => {
  let calls = 0;
  const service = new ChatAutocomplete({
    credentials,
    fetcher: async (url, init) => {
      calls++;
      assert.equal(url, "https://api.deepseek.com/v1/chat/completions");
      assert.equal(init.headers.Authorization, "Bearer secret-only-on-server");
      const request = JSON.parse(init.body);
      assert.equal(request.model, "deepseek-v4-flash");
      assert.deepEqual(JSON.parse(request.messages[1].content), {
        recent_history: input.history,
        typed_prefix: input.prefix,
      });
      return Response.json({
        choices: [{ message: { content: "验证后合并" } }],
      });
    },
  });
  assert.deepEqual(await service.complete({ ...args, user: "other" }), {
    available: false,
    suffix: "",
  });
  assert.equal(calls, 0);
  assert.deepEqual(await service.complete(args), {
    available: true,
    suffix: "验证后合并",
  });
  assert.equal(calls, 1);
  assert.equal(service.active.size, 0);
});
test("replacement aborts stale work but remains isolated across rooms and cleans up correctly", async () => {
  const signals = [];
  const resolves = [];
  const service = new ChatAutocomplete({
    credentials,
    fetcher: async (_url, init) => {
      signals.push(init.signal);
      return new Promise((resolve) => resolves.push(resolve));
    },
  });
  const first = service.complete(args);
  await new Promise((r) => setImmediate(r));
  const second = service.complete(args);
  await new Promise((r) => setImmediate(r));
  assert.equal(signals[0].aborted, true);
  assert.equal(signals[1].aborted, false);
  const third = service.complete({
    ...args,
    input: { ...input, id: "33333333-3333-4333-8333-333333333334" },
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(signals[1].aborted, false);
  for (const resolve of resolves)
    resolve(Response.json({ choices: [{ message: { content: "继续" } }] }));
  await Promise.all([first, second, third]);
  assert.equal(service.active.size, 0);
});
test("provider failures never become application auth errors and budgets bound background calls", async () => {
  let calls = 0;
  const service = new ChatAutocomplete({
    credentials,
    fetcher: async () => {
      calls++;
      return Response.json({ error: "secret-provider-body" }, { status: 401 });
    },
  });
  await assert.rejects(service.complete(args), {
    status: 503,
    message: "AI 补全暂不可用",
  });
  for (let i = 0; i < 29; i++)
    await assert.rejects(service.complete(args), { status: 503 });
  await assert.rejects(service.complete(args), { status: 429 });
  assert.equal(calls, 30);
});
test("invalid provider output and oversized bodies cannot turn into an editable or retained suggestion", async () => {
  for (const content of [
    "{broken",
    JSON.stringify({ choices: [{ message: { content: "x".repeat(70000) } }] }),
  ]) {
    const service = new ChatAutocomplete({
      credentials,
      fetcher: async () => new Response(content),
    });
    await assert.rejects(service.complete(args), { status: 503 });
    assert.equal(service.active.size, 0);
  }
});
