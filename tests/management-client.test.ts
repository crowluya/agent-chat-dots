import { test } from "node:test";
import assert from "node:assert/strict";
import { installSession, beginSessionChange } from "../src/browser-session.ts";
import {
  managementClient,
  managementKey,
  ManagementError,
} from "../src/management-client.ts";
import { api } from "../src/api.ts";
import { networkRequests } from "../src/request-scheduler.ts";

const first = {
  connectionId: "conn:one",
  principalId: "same",
  generation: "g1",
  scopeId: "same",
};
const second = { ...first, connectionId: "conn", generation: "g2" };

test("late old 401 cannot log out or overwrite a newer session", async (t) => {
  installSession(first);
  let release!: (response: Response) => void;
  t.mock.method(
    globalThis,
    "fetch",
    () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
  );
  const oldRead = managementClient(first).issue("same");
  installSession(second);
  release(
    new Response(
      JSON.stringify({ error: "expired", outcome: "not_submitted" }),
      { status: 401 },
    ),
  );
  await assert.rejects(
    oldRead,
    (e) => e instanceof ManagementError && e.code === "STALE_SESSION",
  );
  // No window exists in this test: an accidental auth-expired dispatch fails it.
});

test("legacy requests queued before a session switch never use the new cookie", async (t) => {
  installSession(first);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response("{}");
  });
  const releases: (() => void)[] = [];
  const occupied = Array.from({ length: 6 }, () =>
    networkRequests.run(
      () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        }),
    ),
  );
  const read = api("/api/agents", "same");
  installSession(second);
  releases.forEach((release) => release());
  await Promise.all(occupied);
  await assert.rejects(read, /会话已切换/);
  assert.equal(calls, 0);
});

test("management cache keys include connection/principal/scope/kind/session and opaque IDs", () => {
  assert.notEqual(
    managementKey(first, "issue", "same"),
    managementKey(second, "issue", "same"),
  );
  assert.notEqual(
    managementKey(first, "issue", "same"),
    managementKey(first, "comment", "same"),
  );
  assert.notEqual(
    managementKey(first, "issue", "same"),
    managementKey({ ...first, principalId: "other" }, "issue", "same"),
  );
  assert.notEqual(
    managementKey(first, "issue", "same"),
    managementKey({ ...first, scopeId: "other" }, "issue", "same"),
  );
});

test("write transport failure, cancellation and broken success are unknown, without retry", async (t) => {
  installSession(first);
  let calls = 0;
  const mock = t.mock.method(globalThis, "fetch", async () => {
    calls++;
    throw new DOMException("cancelled after commit", "AbortError");
  });
  const client = managementClient(first);
  await assert.rejects(
    client.addComment("same", "once", "management_only"),
    (e) => e instanceof ManagementError && e.outcome === "unknown",
  );
  assert.equal(calls, 1);
  mock.mock.mockImplementation(async () => {
    calls++;
    return new Response("{broken");
  });
  await assert.rejects(
    client.createIssue({ title: "once", description: "", projectId: null }),
    (e) => e instanceof ManagementError && e.outcome === "unknown",
  );
  assert.equal(calls, 2);
  mock.mock.mockImplementation(async () => {
    calls++;
    return new Response(
      JSON.stringify({
        outcome: "committed",
        execution: "not_requested",
        value: { id: "created" },
      }),
    );
  });
  assert.equal(
    (
      await client.createIssue({
        title: "once",
        description: "",
        projectId: null,
      })
    ).outcome,
    "committed",
  );
  mock.mock.mockImplementation(async () => {
    throw new TypeError("refresh failed");
  });
  await assert.rejects(
    client.issue("created"),
    (e) => e instanceof ManagementError && e.outcome === "not_submitted",
  );
  assert.equal(calls, 3);
});

test("session transitions fence late legacy 401s and in-flight management writes", async (t) => {
  installSession(first);
  let release!: (response: Response) => void;
  t.mock.method(
    globalThis,
    "fetch",
    () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
  );
  const old = api("/api/agents", "same");
  beginSessionChange();
  installSession(second);
  release(new Response("{}", { status: 401 }));
  await assert.rejects(old, /会话已切换/);
  const pending = managementClient(second).addComment(
    "same",
    "once",
    "management_only",
  );
  beginSessionChange();
  installSession({ ...second, generation: "g3" });
  release(
    new Response(
      JSON.stringify({
        outcome: "committed",
        value: { id: "comment" },
        execution: "not_requested",
      }),
    ),
  );
  await assert.rejects(
    pending,
    (e) =>
      e instanceof ManagementError &&
      e.code === "STALE_SESSION" &&
      e.outcome === "unknown",
  );
});
