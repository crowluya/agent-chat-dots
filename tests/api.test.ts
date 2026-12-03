import { test } from "node:test";
import assert from "node:assert/strict";
import { api, ApiError, mergeMessages, activityOrder } from "../src/api.ts";

test("send response loss and invalid accepted JSON remain uncertain without automatic retry", async (t) => {
  let calls = 0;
  const mocked = t.mock.method(globalThis, "fetch", async () => {
    calls++;
    throw new TypeError("connection lost after commit");
  });
  await assert.rejects(
    api("/api/chat/sessions/test/messages", "workspace", {
      method: "POST",
      body: JSON.stringify({ content: "only once" }),
    }),
    (e) => e instanceof ApiError && e.uncertain,
  );
  assert.equal(calls, 1);
  mocked.mock.mockImplementation(async () => {
    calls++;
    return new Response("invalid-json", { status: 201 });
  });
  await assert.rejects(
    api("/api/chat/sessions/test/messages", "workspace", {
      method: "POST",
      body: JSON.stringify({ content: "only once" }),
    }),
    (e) => e instanceof ApiError && e.uncertain && e.status === 201,
  );
  assert.equal(calls, 2);
  mocked.mock.mockImplementation(
    async () =>
      new Response(JSON.stringify({ error: "content is required" }), {
        status: 400,
      }),
  );
  await assert.rejects(
    api("/api/chat/sessions/test/messages", "workspace", {
      method: "POST",
      body: "{}",
    }),
    (e) => e instanceof ApiError && !e.uncertain && e.status === 400,
  );
});

test("message replay deduplicates native IDs without dropping equal-time distinct messages", () => {
  const common = {
    chat_session_id: "session",
    role: "assistant" as const,
    created_at: "2026-10-19T00:00:00Z",
  };
  const initial = [
    { ...common, id: "a", content: "partial" },
    { ...common, id: "b", content: "second" },
  ];
  const replay = [{ ...common, id: "a", content: "complete", task_id: "task" }];
  const merged = mergeMessages(initial, replay);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].content, "complete");
  assert.equal(merged[0].task_id, "task");
  assert.equal(merged[1].id, "b");
});

test("activity comparisons preserve native sub-millisecond ordering", () => {
  assert(
    activityOrder("2026-10-19T00:00:00.123457Z") >
      activityOrder("2026-10-19T00:00:00.123456Z"),
  );
  assert.equal(
    activityOrder("2026-10-19T00:00:00Z"),
    activityOrder("2026-10-19T00:00:00.000000000Z"),
  );
});

test("same-second native user/assistant order survives replay and older-page prepend", () => {
  const common = {
    chat_session_id: "session",
    created_at: "2026-10-19T00:00:00Z",
  };
  const older = [
    { ...common, id: "z-user", role: "user" as const, content: "question" },
    {
      ...common,
      id: "a-assistant",
      role: "assistant" as const,
      content: "answer",
    },
  ];
  const newer = [
    { ...common, id: "b-user", role: "user" as const, content: "followup" },
  ];
  assert.deepEqual(
    mergeMessages(older, newer, older).map((m) => m.id),
    ["z-user", "a-assistant", "b-user"],
  );
});

test("a broken response body is a transport error, not a JSON format error, and a confirmed write is never retried", async (t) => {
  let calls = 0;
  const mock = t.mock.method(globalThis, "fetch", async () => {
    calls++;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"partial":'));
        controller.error(new TypeError("connection closed"));
      },
    });
    return new Response(stream, { status: 200 });
  });
  await assert.rejects(
    api("/api/chat/sessions/id/messages/page", "w"),
    (e) =>
      e instanceof ApiError &&
      e.message.includes("传输中断") &&
      !e.message.includes("无法解析") &&
      !e.uncertain,
  );
  await assert.rejects(
    api("/api/chat/sessions/id/messages", "w", { method: "POST", body: "{}" }),
    (e) =>
      e instanceof ApiError && e.message.includes("传输中断") && e.uncertain,
  );
  assert.equal(calls, 2);
  mock.mock.mockImplementation(
    async () => new Response("{invalid json", { status: 200 }),
  );
  await assert.rejects(
    api("/api/chat/sessions/id/messages/page", "w"),
    (e) => e instanceof ApiError && e.message.includes("无法解析"),
  );
});

test("a timeout after response headers is reported as a timeout without a format error or automatic retry", async (t) => {
  const controller = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => controller.signal);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    const response = new Response('{"partial":', { status: 200 });
    response.json = async () => {
      const error = new DOMException("download timed out", "TimeoutError");
      controller.abort(error);
      throw error;
    };
    return response;
  });
  await assert.rejects(
    api("/api/chat/sessions/id/messages/page", "w"),
    (e) =>
      e instanceof ApiError &&
      e.message.includes("超时") &&
      !e.message.includes("无法解析") &&
      !e.uncertain,
  );
  assert.equal(calls, 1);
});

test("caller deadlines are translated before headers and during body reads, but navigation aborts propagate", async (t) => {
  const deadline = new DOMException("signal timed out", "TimeoutError");
  const signal = AbortSignal.abort(deadline);
  const mock = t.mock.method(globalThis, "fetch", async () => {
    throw deadline;
  });
  await assert.rejects(
    api("/app/groups/id/conversation", "w", { signal }),
    (e) =>
      e instanceof ApiError &&
      e.message.includes("超时") &&
      !e.message.includes("signal") &&
      !e.uncertain,
  );
  await assert.rejects(
    api("/app/groups/id/messages", "w", { signal, method: "POST", body: "{}" }),
    (e) => e instanceof ApiError && e.uncertain,
  );
  mock.mock.mockImplementation(async () => {
    const response = new Response("{}");
    response.json = async () => {
      throw deadline;
    };
    return response;
  });
  await assert.rejects(
    api("/app/groups/id/conversation", "w", { signal }),
    (e) => e instanceof ApiError && e.message.includes("超时"),
  );
  const cancel = new DOMException("navigation", "AbortError");
  mock.mock.mockImplementation(async () => {
    throw cancel;
  });
  await assert.rejects(
    api("/app/groups/id/conversation", "w", {
      signal: AbortSignal.abort(cancel),
    }),
    (e) => e === cancel,
  );
});
