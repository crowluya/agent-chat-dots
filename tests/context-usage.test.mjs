import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { json, createGateway } from "../server/gateway.mjs";
import {
  cleanContextUsage,
  latestContextUsage,
} from "../server/context-usage.mjs";
import { CodexMetrics, ClaudeMetrics } from "../server/generation-adapters.mjs";
const U = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  W = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  T = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const listen = async (s) => {
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${s.address().port}`;
};
const stop = async (s) => {
  s.closeAllConnections();
  await new Promise((r) => s.close(r));
};
test("context samples are numeric-only, ordered by observation, and preserve unknown limits", () => {
  const value = {
    used_tokens: 123800,
    window_tokens: 300000,
    input_tokens: 122800,
    output_tokens: 1000,
    cache_read_tokens: 30000,
    observed_at: 1,
    secret: "never-publish",
  };
  assert(!JSON.stringify(cleanContextUsage(value)).includes("secret"));
  assert.equal(
    cleanContextUsage({ ...value, window_tokens: 0 }).window_tokens,
    null,
  );
  assert.equal(cleanContextUsage({ ...value, used_tokens: -1 }), null);
  assert.equal(
    latestContextUsage([
      { input: { context_usage: value } },
      {
        input: {
          context_usage: { ...value, used_tokens: 10000, observed_at: 2 },
        },
      },
    ]).used_tokens,
    10000,
  );
});
test("Codex uses last model context rather than lifetime total, including after compaction", () => {
  const samples = [],
    a = new CodexMetrics((s) => samples.push(s));
  a.input({ method: "turn/start", params: { threadId: "root" } });
  const send = (last, total) =>
    a.accept(
      {
        method: "thread/tokenUsage/updated",
        params: {
          threadId: "root",
          turnId: "turn",
          tokenUsage: {
            modelContextWindow: 300000,
            total: { inputTokens: total, outputTokens: 5000 },
            last: {
              inputTokens: last - 1000,
              outputTokens: 1000,
              totalTokens: last,
              cachedInputTokens: 1000,
            },
          },
        },
      },
      100,
    );
  send(123800, 1000000);
  send(10000, 1100000);
  assert.equal(samples[0].context_usage.used_tokens, 123800);
  assert.equal(samples[1].context_usage.used_tokens, 10000);
  assert.equal(samples[1].context_usage.window_tokens, 300000);
});
test("Claude reports actual input and cache counts without guessing capacity", () => {
  const samples = [],
    a = new ClaudeMetrics((s) => samples.push(s));
  a.accept(
    {
      type: "stream_event",
      event: {
        type: "message_start",
        message: {
          id: "m",
          usage: {
            input_tokens: 100,
            cache_read_input_tokens: 300,
            cache_creation_input_tokens: 20,
          },
        },
      },
    },
    0,
  );
  a.accept(
    {
      type: "stream_event",
      event: { type: "message_delta", usage: { output_tokens: 30 } },
    },
    100,
  );
  const v = samples.at(-1).context_usage;
  assert.equal(v.used_tokens, 450);
  assert.equal(v.input_tokens, 420);
  assert.equal(v.window_tokens, null);
});
test("BFF context reads authorize the task on every read and never fetch transcript contents", async (t) => {
  let allowed = true,
    reads = 0;
  const native = createServer((req, res) => {
    if (req.url === "/api/me") return json(res, 200, { id: U });
    if (req.url === "/api/workspaces") return json(res, 200, [{ id: W }]);
    if (req.url.startsWith(`/api/tasks/${T}/messages`)) {
      reads++;
      assert.equal(
        new URL(req.url, "http://test").searchParams.get("since"),
        String(Number.MAX_SAFE_INTEGER),
      );
      return json(res, allowed ? 200 : 403, allowed ? [] : { error: "denied" });
    }
    return json(res, 404, {});
  });
  const gateway = createGateway({
    upstream: await listen(native),
    generationMetrics: {
      rows: async () => [
        {
          input: {
            context_usage: {
              used_tokens: 10,
              window_tokens: 100,
              observed_at: 1,
            },
          },
        },
      ],
    },
  });
  const base = await listen(gateway);
  t.after(async () => {
    await stop(gateway);
    await stop(native);
  });
  const path = `/app/tasks/${T}/context`;
  assert.equal((await fetch(base + path)).status, 401);
  const login = await fetch(base + "/app/login/pat", {
    method: "POST",
    headers: { "X-Agent-Chat": "1" },
    body: JSON.stringify({ token: "mul_context_test" }),
  });
  const headers = {
    Cookie: login.headers.get("set-cookie").split(";")[0],
    "X-Workspace-ID": W,
  };
  assert.equal(
    (await (await fetch(base + path, { headers })).json()).context.used_tokens,
    10,
  );
  allowed = false;
  assert.equal((await fetch(base + path, { headers })).status, 403);
  assert.equal(reads, 2);
});
test("group-style private JSON responses compress while preserving no-store and payload integrity", async (t) => {
  const data = {
    messages: Array.from({ length: 20 }, (_, i) => ({
      seq: i,
      content: "消息内容".repeat(100),
    })),
  };
  const server = createServer((req, res) => json(res, 200, data)),
    base = await listen(server);
  t.after(() => stop(server));
  const response = await fetch(base, {
    headers: { "Accept-Encoding": "gzip" },
  });
  assert.equal(response.headers.get("content-encoding"), "gzip");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert(
    Number(response.headers.get("content-length")) <
      Buffer.byteLength(JSON.stringify(data)) / 4,
  );
  assert.deepEqual(await response.json(), data);
});
