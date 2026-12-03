import test from "node:test";
import assert from "node:assert/strict";
import { reportUnauthorized } from "../src/auth-loss.ts";
import { installSession, beginSessionChange } from "../src/browser-session.ts";
const identity = {
  connectionId: "native",
  principalId: "member",
  generation: "one",
};
function browser(t: any) {
  const events: string[] = [];
  t.mock.method(globalThis, "fetch", async () => new Response("{}"));
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      dispatchEvent: (event: Event) => {
        events.push(event.type);
        return true;
      },
    },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  installSession(identity);
  return events;
}
test("resource 401 confirmation coalesces; a valid application session never signs out", async (t) => {
  const events = browser(t);
  let resolve!: (r: Response) => void;
  let checks = 0;
  t.mock.method(globalThis, "fetch", () => {
    checks++;
    return new Promise<Response>((r) => (resolve = r));
  });
  const first = reportUnauthorized(),
    second = reportUnauthorized();
  await Promise.resolve();
  resolve(new Response(JSON.stringify({ user: { id: "member" }, identity })));
  await Promise.all([first, second]);
  assert.equal(checks, 1);
  assert.deepEqual(events, []);
});
test("offline and server failures retain login, while a confirmed expired session signs out", async (t) => {
  const events = browser(t);
  t.mock.method(globalThis, "fetch", () => {
    throw Error("offline");
  });
  await reportUnauthorized();
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("{}", { status: 503 }),
  );
  await reportUnauthorized();
  assert.deepEqual(events, []);
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("{}", { status: 401 }),
  );
  await reportUnauthorized();
  assert.deepEqual(events, ["agent-chat:auth-expired"]);
});
test("late confirmations cannot sign out a newer login; another-tab cookie changes trigger recovery", async (t) => {
  const events = browser(t);
  let resolve!: (r: Response) => void;
  t.mock.method(
    globalThis,
    "fetch",
    () => new Promise<Response>((r) => (resolve = r)),
  );
  const old = reportUnauthorized();
  await Promise.resolve();
  beginSessionChange();
  installSession({ ...identity, generation: "two" });
  resolve(new Response("{}", { status: 401 }));
  await old;
  assert.deepEqual(events, []);
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        JSON.stringify({
          user: { id: "member" },
          identity: { ...identity, generation: "three" },
        }),
      ),
  );
  await reportUnauthorized();
  assert.deepEqual(events, ["agent-chat:session-changed"]);
});
