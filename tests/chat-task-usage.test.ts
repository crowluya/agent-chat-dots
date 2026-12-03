import assert from "node:assert/strict";
import test from "node:test";
import {
  chatTaskPageSize,
  chatTaskUsageEndpoint,
  readOlderChatTask,
  replyTokenTotals,
} from "../src/chat-task-usage.ts";
import { usageTotal } from "../src/usage-date-range.ts";

const modelUsage = {
  input_tokens: 100,
  output_tokens: 12,
  cache_read_tokens: 350,
  cache_write_tokens: 7,
};

test("reply counts sum native per-model usage and preserve explicit zeros", () => {
  const totals = replyTokenTotals([modelUsage, modelUsage]);
  assert.deepEqual(totals, {
    input_tokens: 200,
    output_tokens: 24,
    cache_read_tokens: 700,
    cache_write_tokens: 14,
  });
  assert.equal(usageTotal(totals!), 938);
  assert.equal(
    usageTotal(
      replyTokenTotals([
        {
          input_tokens: 0,
          output_tokens: 0,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
        },
      ])!,
    ),
    0,
  );
  for (const invalid of [
    undefined,
    [],
    [{}],
    [{ ...modelUsage, input_tokens: -1 }],
    [{ ...modelUsage, output_tokens: "12" }],
  ]) {
    assert.equal(replyTokenTotals(invalid), null);
  }
});

test("older chat replies use the exact run from native task history", async () => {
  const agentID = "11111111-1111-4111-8111-111111111111";
  const oldest = {
    id: "22222222-2222-4222-8222-222222222222",
    created_at: "2026-11-24T11:00:00Z",
  };
  const earlier = {
    id: "33333333-3333-4333-8333-333333333333",
    created_at: "2026-11-22T05:01:02.123456Z",
  };
  const wanted = {
    id: "44444444-4444-4444-8444-444444444444",
    created_at: "2026-11-21T00:01:00Z",
  };
  const cursors: string[] = [];
  const result = await readOlderChatTask(
    async (path) => {
      const query = new URL(path, "http://fixture").searchParams;
      assert.equal(query.get("include_usage"), "true");
      cursors.push(query.get("before")!);
      return cursors.length === 1
        ? Array(chatTaskPageSize).fill(earlier)
        : [wanted];
    },
    chatTaskUsageEndpoint(agentID),
    wanted.id,
    oldest,
    "2026-11-22T07:01:00Z",
  );
  assert.deepEqual(result, wanted);
  assert.deepEqual(cursors, [
    "2026-11-22T07:01:00.001Z|ffffffff-ffff-ffff-ffff-ffffffffffff",
    earlier.created_at + "|" + earlier.id,
  ]);
  let requests = 0;
  const resultOnLegacyServer = await readOlderChatTask(
    async () => {
      requests++;
      return Array(chatTaskPageSize).fill(oldest);
    },
    chatTaskUsageEndpoint(agentID),
    wanted.id,
    oldest,
    "2026-11-24T12:00:00Z",
  );
  assert.equal(resultOnLegacyServer, null);
  assert.equal(requests, 1);
});
