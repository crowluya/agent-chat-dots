import test from "node:test";
import assert from "node:assert/strict";
import { createChatPageReader } from "../src/chat-page-reader.ts";
import { createRequestScheduler } from "../src/request-scheduler.ts";
const turn = () => new Promise<void>((r) => setImmediate(r));
const path = "/api/chat/sessions/room/messages/page?limit=20";

test("opening a queued background history read promotes the same request without restarting it", async () => {
  const scheduler = createRequestScheduler({ max: 3, background: 1 });
  let unblock!: () => void;
  const blocker = scheduler.run(
    () =>
      new Promise<void>((r) => {
        unblock = r;
      }),
    { priority: "background" },
  );
  let calls = 0,
    release!: (v: unknown) => void,
    signal!: AbortSignal;
  const pages = createChatPageReader(
    <T>(_path: string, _ws: string, init: any) =>
      scheduler.run(
        () => {
          calls++;
          signal = init.signal;
          return new Promise<T>((r) => {
            release = r;
          });
        },
        {
          priority: init.requestPriority,
          signal: init.signal,
          onQueued: init.onRequestQueued,
        },
      ),
  );
  const bg = pages.read(path, "w", new AbortController().signal, "background");
  await turn();
  assert.equal(calls, 0);
  const fg = pages.read(path, "w", new AbortController().signal);
  await turn();
  assert.equal(calls, 1);
  assert.equal(signal.aborted, false);
  release({ messages: ["new"] });
  assert.deepEqual(await bg, await fg);
  unblock();
  await blocker;
});

test("cancelling one consumer keeps the other live; last cancellation stops the transport", async () => {
  let release!: (v: unknown) => void, transport!: AbortSignal;
  const pages = createChatPageReader(<T>(_p: string, _w: string, i: any) => {
    transport = i.signal;
    return new Promise<T>((r) => {
      release = r;
    });
  });
  const a = new AbortController(),
    b = new AbortController();
  const first = pages.read(path, "w", a.signal, "background"),
    second = pages.read(path, "w", b.signal);
  const rejected = assert.rejects(first, { name: "AbortError" });
  await turn();
  a.abort();
  await rejected;
  assert.equal(transport.aborted, false);
  release("done");
  assert.equal(await second, "done");
  const c = new AbortController();
  const last = pages.read(path, "w", c.signal);
  const cancelled = assert.rejects(last, { name: "AbortError" });
  await turn();
  c.abort();
  await cancelled;
  assert.equal(transport.aborted, true);
});

test("a just-finished prefetch can hand off once, but later foreground reads and invalidations fetch fresh data", async () => {
  let calls = 0;
  const pages = createChatPageReader(
    async <T>() => ({ version: ++calls }) as T,
  );
  const signal = new AbortController().signal;
  await pages.read(path, "w", signal, "background");
  assert.equal(calls, 1);
  await pages.read(path, "w", signal);
  assert.equal(calls, 1);
  await pages.read(path, "w", signal);
  assert.equal(calls, 2);
  await pages.read(path, "w", signal, "background");
  assert.equal(calls, 3);
  await pages.read(path, "other", signal);
  assert.equal(calls, 4);
});

test("cache release aborts old requests and cannot share pages with another confirmed cache instance", async () => {
  let release!: (v: unknown) => void;
  const old = createChatPageReader(
    <T>() =>
      new Promise<T>((r) => {
        release = r;
      }),
  );
  const request = old.read(path, "w", new AbortController().signal);
  const cancelled = assert.rejects(request, { name: "AbortError" });
  await turn();
  old.clear();
  await cancelled;
  release("old-account");
  await turn();
  const next = createChatPageReader(async <T>() => "new-account" as T);
  assert.equal(
    await next.read(path, "w", new AbortController().signal),
    "new-account",
  );
});
