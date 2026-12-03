import { test } from "node:test";
import assert from "node:assert/strict";
import { taskMessageReader } from "../src/task-messages.ts";
import { readFlight } from "../src/read-flight.ts";
import type { TaskLog } from "../src/api.ts";
const row = (seq: number): TaskLog => ({
  task_id: "task",
  seq,
  type: "text",
  content: `part ${seq}`,
});

test("half-second refresh replaces metrics despite response latency and shares overlapping reads", async (t) => {
  let now = 20000;
  t.mock.method(Date, "now", () => now);
  let calls = 0;
  let release!: (rows: TaskLog[]) => void;
  const load = taskMessageReader(async () => {
    calls++;
    return new Promise<TaskLog[]>((resolve) => (release = resolve));
  });
  const metric = (output_tokens: number): TaskLog => ({
    task_id: "task",
    seq: -100,
    type: "generation_metrics",
    input: { version: 1, output_tokens },
  });
  const first = load("u", "w", "task");
  now += 100;
  release([row(1), metric(100)]);
  await first;
  now = 20249;
  assert.equal((await load("u", "w", "task"))[0].input?.output_tokens, 100);
  assert.equal(calls, 1);
  now = 20499; // A 500ms timer can fire slightly early.
  const second = load("u", "w", "task");
  assert.equal(calls, 2); // Only 399ms since the previous response finished.
  now = 21500; // A slow response must not cause overlapping upstream requests.
  const concurrent = load("u", "w", "task");
  assert.equal(calls, 2);
  release([metric(200)]);
  const rows = await second;
  assert.deepEqual(await concurrent, rows);
  assert.deepEqual(
    rows.map((r) => r.seq),
    [-100, 1],
  );
  assert.equal(rows[0].input?.output_tokens, 200);
});

test("local metric snapshots never advance the native cursor and replace vanished or invalid samples", async (t) => {
  let now = 20000;
  t.mock.method(Date, "now", () => now);
  const paths: string[] = [];
  const metric: TaskLog = {
    task_id: "task",
    seq: -100,
    type: "generation_metrics",
    input: { version: 1 },
  };
  const load = taskMessageReader(async (endpoint) => {
    paths.push(endpoint);
    return paths.length === 1
      ? [row(3), metric]
      : paths.length === 2
        ? [metric]
        : [];
  });
  assert.equal((await load("u", "w", "task")).length, 2);
  now += 2000;
  assert.equal((await load("u", "w", "task")).length, 2);
  now += 2000;
  assert.deepEqual(await load("u", "w", "task"), [row(3)]);
  assert.deepEqual(paths.slice(1), [
    "/api/tasks/task/messages?since=3",
    "/api/tasks/task/messages?since=3",
  ]);
});

test("push updates the shared cache through slow REST and task completion without moving its native cursor", async (t) => {
  let now = 20000;
  t.mock.method(Date, "now", () => now);
  let release!: (rows: TaskLog[]) => void;
  const paths: string[] = [];
  const metric = (tokens: number): TaskLog => ({
    task_id: "t",
    seq: -7,
    type: "generation_metrics",
    input: { output_tokens: tokens },
  });
  const load = taskMessageReader(async (path) => {
    paths.push(path);
    return new Promise<TaskLog[]>((resolve) => (release = resolve));
  });
  const pending = load("u", "w", "t");
  load.replaceMetrics("other", "w", "t", [metric(999)]);
  load.replaceMetrics("u", "w", "t", [metric(200)]);
  release([row(1), metric(100)]);
  assert.equal((await pending)[0].input?.output_tokens, 200);
  assert.equal((await load("u", "w", "t"))[0].input?.output_tokens, 200);
  now += 500;
  const next = load("u", "w", "t");
  assert.equal(paths.at(-1), "/api/tasks/t/messages?since=1");
  load.replaceMetrics("u", "w", "t", []);
  release([metric(300)]);
  assert.deepEqual(
    (await next).map((r) => r.seq),
    [1],
  );
});

test("task logs share concurrent reads and recover all REST history before advancing the delta cursor", async (t) => {
  let now = 20000;
  t.mock.method(Date, "now", () => now);
  const paths: string[] = [];
  let release!: (rows: TaskLog[]) => void;
  const load = taskMessageReader(async (endpoint) => {
    paths.push(endpoint);
    return new Promise<TaskLog[]>((resolve) => (release = resolve));
  });
  const first = load("user", "workspace", "task"),
    concurrent = load("user", "workspace", "task");
  assert.equal(paths.length, 1);
  release([row(1), row(2), row(3)]);
  assert.deepEqual(
    (await first).map((r) => r.seq),
    [1, 2, 3],
  );
  assert.deepEqual(await concurrent, await first);
  now += 2000;
  const delta = load("user", "workspace", "task");
  assert.equal(paths.at(-1), "/api/tasks/task/messages?since=3");
  release([row(4), row(5)]);
  assert.deepEqual(
    (await delta).map((r) => r.seq),
    [1, 2, 3, 4, 5],
  );
  now += 2000;
  const other = load("other-user", "workspace", "task");
  assert.equal(paths.at(-1), "/api/tasks/task/messages");
  release([row(1)]);
  assert.equal((await other).length, 1);
  now += 2000;
  const otherWorkspace = load("user", "other-workspace", "task");
  assert.equal(paths.at(-1), "/api/tasks/task/messages");
  release([row(1)]);
  await otherWorkspace;
});

test("failed delta retains the cursor and never replaces a complete cached history", async (t) => {
  let now = 20000;
  t.mock.method(Date, "now", () => now);
  let calls = 0;
  const paths: string[] = [];
  const load = taskMessageReader(async (endpoint) => {
    paths.push(endpoint);
    calls++;
    if (calls === 2) throw Error("offline");
    return calls === 1 ? [row(1), row(2)] : [row(3)];
  });
  await load("u", "w", "t");
  now += 2000;
  await assert.rejects(load("u", "w", "t"), /offline/);
  const rows = await load("u", "w", "t");
  assert.deepEqual(paths.slice(1), [
    "/api/tasks/t/messages?since=2",
    "/api/tasks/t/messages?since=2",
  ]);
  assert.deepEqual(
    rows.map((r) => r.seq),
    [1, 2, 3],
  );
});

test("slow polling shares a read while a mutation epoch can request a fresh snapshot", async () => {
  const read = readFlight<string>();
  let release!: (value: string) => void;
  let calls = 0;
  const first = read("session:epoch1", () => {
    calls++;
    return new Promise<string>((r) => (release = r));
  });
  const poll = read("session:epoch1", async () => {
    calls++;
    return "unexpected duplicate";
  });
  const acknowledged = await read("session:epoch2", async () => {
    calls++;
    return "confirmed message";
  });
  release("before send");
  assert.equal(await first, "before send");
  assert.equal(await poll, "before send");
  assert.equal(acknowledged, "confirmed message");
  assert.equal(calls, 2);
});

test("leaving a conversation cancels its log download without advancing the REST cursor or cancelling another workspace", async () => {
  const paths: string[] = [];
  let firstSignal: AbortSignal | undefined;
  const load = taskMessageReader(async (endpoint, _workspace, init) => {
    paths.push(endpoint);
    if (paths.length > 1) return [row(1)];
    firstSignal = init!.signal!;
    return new Promise<TaskLog[]>((_resolve, reject) => {
      firstSignal!.addEventListener(
        "abort",
        () => reject(firstSignal!.reason),
        { once: true },
      );
    });
  });
  const pending = load("user", "workspace", "task");
  load.cancel("user", "another-workspace");
  assert.equal(firstSignal!.aborted, false);
  load.cancel("user", "workspace");
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual(
    (await load("user", "workspace", "task")).map((r) => r.seq),
    [1],
  );
  assert.deepEqual(paths, [
    "/api/tasks/task/messages",
    "/api/tasks/task/messages",
  ]);
});

test("pushed feedback renders before an in-flight REST request and REST repairs replayed prefixes without trusting another task", async () => {
  const { mergeReplyRows } = await import("../src/task-messages.ts");
  let release!: (rows: TaskLog[]) => void;
  const load = taskMessageReader(
    async () => new Promise<TaskLog[]>((resolve) => (release = resolve)),
  );
  const pending = load("u", "w", "task");
  const feedback = { ...row(1), content: "第一条进展：开始核查。" };
  assert.deepEqual(
    mergeReplyRows(
      [],
      [
        feedback,
        { ...row(2), task_id: "other", content: "PRIVATE" },
        { ...row(-3), type: "generation_metrics" },
      ],
      "task",
    ),
    [feedback],
  );
  release([feedback, { ...row(2), content: "检查完成，继续处理。" }]);
  const rest = await pending;
  const combined = mergeReplyRows(
    rest,
    [{ ...feedback, content: "第一条进展" }, feedback],
    "task",
  );
  assert.equal(combined[0].content, feedback.content);
  assert.equal(combined.length, 2);
  assert.equal(combined[1].content, "检查完成，继续处理。");
});

test("cancelling a historical consumer preserves another live consumer; last cancellation aborts the shared transport", async () => {
  let transportSignal!: AbortSignal, release!: (rows: TaskLog[]) => void;
  const reader = taskMessageReader(async (_path, _ws, init) => {
    transportSignal = init!.signal!;
    return new Promise((resolve) => (release = resolve));
  });
  const one = new AbortController(),
    two = new AbortController();
  const a = reader("u", "w", "t", one.signal),
    b = reader("u", "w", "t", two.signal);
  const rejected = assert.rejects(a, { name: "AbortError" });
  one.abort();
  await rejected;
  assert.equal(transportSignal.aborted, false);
  release([row(1)]);
  await b;
  const last = new AbortController();
  const other = reader("u", "w", "other", last.signal);
  const rejectedLast = assert.rejects(other, { name: "AbortError" });
  last.abort();
  await rejectedLast;
  assert.equal(transportSignal.aborted, true);
  release([]);
});

test("live task feedback is available before opening a chat and isolated by login/workspace", async () => {
  const reader = taskMessageReader(async () => []);
  reader.ingest("login-a", "w", row(10));
  assert.equal(reader.peek("login-a", "w", "task")[0].seq, 10);
  assert.deepEqual(reader.peek("login-b", "w", "task"), []);
  assert.deepEqual(reader.peek("login-a", "other", "task"), []);
});

test("late REST cannot roll back a frame received while reading, and live frames do not advance REST cursors", async () => {
  let release!: (v: TaskLog[]) => void;
  const urls: string[] = [];
  const reader = taskMessageReader(async (url) => {
    urls.push(url);
    return new Promise<TaskLog[]>((r) => {
      release = r;
    });
  });
  const first = reader("p", "w", "task");
  reader.ingest("p", "w", { ...row(1), content: "live latest" });
  release([{ ...row(1), content: "older REST" }]);
  assert.equal((await first)[0].content, "live latest");
  reader.ingest("p", "w", row(99));
  const at = Date.now;
  try {
    Date.now = () => at() + 1000;
    const next = reader("p", "w", "task");
    assert.match(urls[1], /since=1$/);
    release([{ ...row(1), content: "REST repaired full content" }]);
    assert.equal(
      (await next).find((r) => r.seq === 1)?.content,
      "REST repaired full content",
    );
  } finally {
    Date.now = at;
  }
});

test("task permission denial clears cached live feedback and ignores pushes until a successful recheck", async () => {
  let denied = true;
  const reader = taskMessageReader(async () => {
    if (denied) throw Object.assign(Error("denied"), { status: 403 });
    return [row(3)];
  });
  reader.ingest("p", "w", row(1));
  await assert.rejects(reader("p", "w", "task"));
  reader.ingest("p", "w", row(2));
  assert.deepEqual(reader.peek("p", "w", "task"), []);
  denied = false;
  await reader("p", "w", "task");
  assert.equal(reader.peek("p", "w", "task")[0].seq, 3);
});

test("a visible running task promotes its queued log read without duplicating the transport", async () => {
  const { createRequestScheduler } =
    await import("../src/request-scheduler.ts");
  const scheduler = createRequestScheduler({ max: 3, background: 1 });
  let unblock!: () => void;
  const blocker = scheduler.run(
    () =>
      new Promise<void>((r) => {
        unblock = r;
      }),
    { priority: "background" },
  );
  let calls = 0;
  const reader = taskMessageReader((_p, _w, init) =>
    scheduler.run(
      async () => {
        calls++;
        return [row(1)];
      },
      {
        priority: init?.requestPriority,
        signal: init?.signal || undefined,
        onQueued: init?.onRequestQueued,
      },
    ),
  );
  const bg = reader("p", "w", "task");
  assert.equal(calls, 0);
  const fg = reader("p", "w", "task", undefined, "foreground");
  assert.equal(calls, 1);
  await Promise.all([bg, fg]);
  unblock();
  await blocker;
});

test("buffering a live frame does not truncate previously loaded complete task history", async () => {
  const reader = taskMessageReader(async () =>
    Array.from({ length: 2100 }, (_, i) => row(i + 1)),
  );
  await reader("p", "w", "task");
  reader.ingest("p", "w", row(2101));
  assert.equal(reader.peek("p", "w", "task").length, 2101);
});
