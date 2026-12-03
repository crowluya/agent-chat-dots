import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createGateway } from "../server/gateway.mjs";
import {
  nativeFixture,
  listen,
  close,
  W,
  A,
  I,
} from "./helpers/management-fixture.mjs";
import { paperclipFixture, P, U } from "./helpers/paperclip-fixture.mjs";
export async function setup(t, backend = "paperclip", options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "paperclip-management-"));
  const native = backend === "paperclip" ? paperclipFixture() : nativeFixture(),
    upstream = await listen(native.server);
  const storePath = path.join(dir, "groups.json"),
    conversationPath = path.join(dir, "native.sqlite");
  if (backend === "paperclip") {
    await writeFile(storePath, "original native group canary");
    await writeFile(conversationPath, "original native SQLite canary");
  }
  const gateway = createGateway({
    upstream,
    backend,
    storePath,
    conversationPath,
    ...options,
  });
  const base = await listen(gateway);
  t.after(async () => {
    await close(gateway);
    await gateway.gatewayClosed;
    await close(native.server);
    await rm(dir, { recursive: true, force: true });
  });
  async function login(previousCookie) {
    const res = await fetch(base + "/app/login/pat", {
      method: "POST",
      headers: {
        "X-Agent-Chat": "1",
        "Content-Type": "application/json",
        ...(previousCookie ? { Cookie: previousCookie } : {}),
      },
      body: JSON.stringify({
        token: backend === "paperclip" ? "fixture-board-key" : "mul_fixture",
      }),
    });
    assert.equal(res.status, 200);
    return {
      cookie: res.headers.get("set-cookie").split(";")[0],
      ...(await res.json()),
    };
  }
  const auth = await login();
  const request = async (
    route,
    {
      method = "GET",
      data,
      scope = W,
      cookie = auth.cookie,
      identity = auth.identity,
    } = {},
  ) => {
    const res = await fetch(
      base +
        (route.startsWith("/app/") || route.startsWith("/api/")
          ? route
          : "/app/management" + route),
      {
        method,
        headers: {
          Cookie: cookie,
          "X-Agent-Chat": "1",
          "Content-Type": "application/json",
          "X-Workspace-ID": scope,
          "X-Management-Session": identity.generation,
        },
        ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
      },
    );
    return { status: res.status, data: await res.json() };
  };
  return { ...native, base, auth, request, login, storePath, conversationPath };
}
for (const backend of ["multica", "paperclip"])
  test(`shared read contract: ${backend}, profiles/projects/issues/comments/options and scope`, async (t) => {
    const f = await setup(t, backend);
    const session = await f.request("/session");
    assert.equal(session.status, 200);
    assert.equal(session.data.scopes[0].id, W);
    assert(!JSON.stringify(session.data).includes("fixture-board-key"));
    const boot = await f.request("/bootstrap");
    assert.equal(boot.status, 200);
    assert.equal(boot.data.agents.length, 1);
    assert.equal(boot.data.projects.length, 1);
    assert(!JSON.stringify(boot.data).includes("must-never-escape"));
    assert(!Object.hasOwn(boot.data.agents[0], "adapterConfig"));
    assert(!Object.hasOwn(boot.data.agents[0], "runtime_id"));
    for (const [route, key] of [
      ["agents", "name"],
      ["projects", "title"],
      ["issues", "title"],
    ]) {
      const list = await f.request("/" + route);
      assert.equal(list.status, 200);
      assert.equal(list.data.coverage, "complete");
      assert.equal(list.data.items.length, 1);
      const detail = await f.request(
        `/${route}/${encodeURIComponent(list.data.items[0].id)}`,
      );
      assert.equal(detail.status, 200);
      assert.equal(detail.data[key], list.data.items[0][key]);
      assert.equal(detail.data.ref.scopeId, W);
    }
    const options = (await f.request("/issue-options")).data;
    assert(options.statuses.length > 0);
    assert(options.priorities.length > 0);
    assert(options.assignees.some((a) => a.kind === "agent"));
    assert(options.assignees.some((a) => a.kind === "member"));
    assert.equal((await f.request(`/issues/${I}/comments`)).status, 200);
    assert.equal(
      (await f.request("/issues?search=no-match")).data.items.length,
      0,
    );
    assert.equal((await f.request("/issues?status=invalid")).status, 400);
    assert.equal(
      (await f.request("/bootstrap", { scope: "not-authorized" })).status,
      403,
    );
  });
test("Paperclip login and management use the real selected authentication boundary and never open native storage", async (t) => {
  const f = await setup(t);
  const config = (await f.request("/app/config")).data;
  assert.equal(config.login.emailCode, false);
  assert.equal(config.login.tokenLabel, "Board API key");
  assert.equal(f.auth.user.id, U);
  for (const route of [
    "/api/agents",
    "/api/runtimes",
    "/app/groups",
    "/app/events?workspace_id=" + W,
    "/app/extensions/multica/bootstrap",
  ])
    assert.equal((await f.request(route)).status, 422);
  assert.equal(
    (
      await f.request("/app/login/send-code", {
        method: "POST",
        data: { email: "ignored@example.test" },
      })
    ).status,
    422,
  );
  await f.request("/bootstrap");
  await f.request(`/agents/${A}`);
  assert.equal(
    await readFile(f.storePath, "utf8"),
    "original native group canary",
  );
  assert.equal(
    await readFile(f.conversationPath, "utf8"),
    "original native SQLite canary",
  );
  assert(f.state.calls.every((c) => !c.workspace && !c.cookie));
  assert(
    !f.state.calls.some(
      (c) =>
        c.path.includes("runtimes") ||
        c.path.includes("/chat/") ||
        c.path === "/api/me",
    ),
  );
  assert.equal(f.state.writes.length, 0);
});
test("Paperclip instruction permission failure remains unknown and leaves profile readable", async (t) => {
  const f = await setup(t);
  assert.equal(
    (await f.request(`/agents/${A}`)).data.instructions,
    f.state.instructions,
  );
  f.state.instructionsDenied = true;
  const result = await f.request(`/agents/${A}`);
  assert.equal(result.status, 200);
  assert.equal(result.data.instructions, null);
  assert(result.data.instructionsReadReason);
  f.state.foreign = true;
  assert.equal((await f.request(`/issues/${I}`)).status, 403);
});
test("Paperclip native pagination is signed, bound, complete across pages, and rejects nonadvancing responses", async (t) => {
  const f = await setup(t);
  f.state.issues = Array.from({ length: 51 }, (_, i) => ({
    ...f.state.issues[0],
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    title: `Issue ${i}`,
  }));
  const first = (await f.request("/issues")).data;
  assert.equal(first.items.length, 50);
  assert.equal(first.total, null);
  assert(first.nextCursor);
  const next = (
    await f.request("/issues?cursor=" + encodeURIComponent(first.nextCursor))
  ).data;
  assert.equal(next.items.length, 1);
  assert.equal(next.nextCursor, null);
  assert.equal(
    (
      await f.request(
        "/issues?status=backlog&cursor=" + encodeURIComponent(first.nextCursor),
      )
    ).status,
    400,
  );
  f.state.repeated = true;
  assert.equal(
    (await f.request("/issues?cursor=" + encodeURIComponent(first.nextCursor)))
      .status,
    502,
  );
  const relogin = await f.login(f.auth.cookie);
  assert.equal(
    (
      await f.request(
        "/issues?cursor=" + encodeURIComponent(first.nextCursor),
        { cookie: relogin.cookie, identity: relogin.identity },
      )
    ).status,
    400,
  );
});

for (const backend of ["multica", "paperclip"])
  test(`shared write contract: ${backend}, explicit intent, Agent profile/create and Issue/comment flows`, async (t) => {
    const f = await setup(t, backend);
    if (backend === "multica")
      f.state.runtimes = [{ id: "native-runtime", name: "Runtime" }];
    const caps = (await f.request("/session")).data.capabilities;
    const agentIntent = caps["agents.preventExecution"]?.available
      ? "management_only"
      : "allow_execution";
    const issueIntent = caps["issues.preventExecution"]?.available
      ? "management_only"
      : "allow_execution";
    const agent = (await f.request(`/agents/${A}`)).data;
    const updated = await f.request(`/agents/${A}`, {
      method: "PATCH",
      data: {
        name: "Changed profile",
        description: "New description",
        intent: agentIntent,
      },
    });
    assert.equal(updated.data.outcome, "committed");
    assert.equal(updated.data.value.name, "Changed profile");
    assert.equal(
      (await f.request(`/agents/${A}`)).data.description,
      "New description",
    );
    const form = (await f.request("/agent-creation-form")).data;
    assert(form.fields.length > 0);
    const values = Object.fromEntries(
      form.fields.map((field) => [
        field.key,
        field.required && field.defaultValue === ""
          ? field.options?.[0]?.value || "fixture-only"
          : field.defaultValue,
      ]),
    );
    const createdAgent = await f.request("/agents", {
      method: "POST",
      data: {
        profile: {
          name: "New Agent",
          description: "App profile",
          instructions: "New instructions",
        },
        configuration: { formId: form.id, values },
        intent: agentIntent,
      },
    });
    assert.equal(createdAgent.data.outcome, "committed");
    assert.equal(createdAgent.data.value.name, "New Agent");
    assert.equal(
      (await f.request(`/agents/${createdAgent.data.value.id}`)).data
        .instructions,
      "New instructions",
    );
    assert(!Object.hasOwn(createdAgent.data.value, "adapterConfig"));
    const createdIssue = await f.request("/issues", {
      method: "POST",
      data: {
        title: "New Issue",
        description: "App body",
        projectId: null,
        intent: issueIntent,
      },
    });
    assert.equal(createdIssue.data.outcome, "committed");
    assert.equal(createdIssue.data.value.assignee, null);
    const edited = await f.request(`/issues/${I}`, {
      method: "PATCH",
      data: {
        patch: {
          status: "todo",
          priority: "high",
          assignee: { kind: "agent", id: A },
        },
        intent: issueIntent,
      },
    });
    assert.equal(edited.data.outcome, "committed");
    assert.equal(edited.data.value.assignee.id, A);
    assert.equal((await f.request(`/issues/${I}`)).data.status, "todo");
    const comment = await f.request(`/issues/${I}/comments`, {
      method: "POST",
      data: { content: "One comment", intent: issueIntent },
    });
    assert.equal(comment.data.outcome, "committed");
    assert.equal(
      (await f.request(`/issues/${I}/comments`)).data.items.filter(
        (c) => c.content === "One comment",
      ).length,
      1,
    );
    const instructionAgent = (await f.request(`/agents/${A}`)).data;
    const instructionSave = await f.request(`/agents/${A}`, {
      method: "PATCH",
      data: {
        name: instructionAgent.name,
        description: instructionAgent.description,
        instructions: "Shared instruction save",
        ...(instructionAgent.instructionsVersion
          ? { instructionsVersion: instructionAgent.instructionsVersion }
          : {}),
        intent: agentIntent,
      },
    });
    assert.equal(instructionSave.data.outcome, "committed");
    assert.equal(
      (await f.request(`/agents/${A}`)).data.instructions,
      "Shared instruction save",
    );
    assert.equal(f.state.writes.length, 6);
    if (issueIntent === "management_only") assert.equal(f.state.executions, 0);
    else {
      assert.equal(edited.data.execution, "unverified");
      assert.equal(comment.data.execution, "unverified");
      assert.equal(f.state.executions, 2);
      assert.equal(f.state.hires, 1);
      assert(
        f.state.writes.every(
          (w) =>
            !("suppress_run" in w.data) && !("suppress_agent_ids" in w.data),
        ),
      );
    }
  });

test("Paperclip refuses management-only mutations, unknown fields, invalid states and unverified deployment before submission", async (t) => {
  const f = await setup(t);
  const profile = { name: "Name", description: "Description" };
  for (const [route, method, data] of [
    [`/agents/${A}`, "PATCH", profile],
    ["/agents", "POST", { profile, configuration: {} }],
    [
      "/issues",
      "POST",
      { title: "Must not submit", description: "", projectId: null },
    ],
    [
      `/issues/${I}`,
      "PATCH",
      { patch: { priority: "high" }, intent: "management_only" },
    ],
    [
      `/issues/${I}/comments`,
      "POST",
      { content: "No wake allowed", intent: "management_only" },
    ],
  ]) {
    const result = await f.request(route, { method, data });
    assert.equal(result.status, 422);
    assert.equal(result.data.outcome, "not_submitted");
  }
  assert.equal(f.state.submissions, 0);
  assert.equal(f.state.executions, 0);
  for (const data of [
    { patch: { status: "not-real" }, intent: "allow_execution" },
    {
      patch: { assignee: { kind: "member", id: "foreign-user" } },
      intent: "allow_execution",
    },
    { patch: { suppress_run: true }, intent: "allow_execution" },
  ])
    assert.equal(
      (await f.request(`/issues/${I}`, { method: "PATCH", data })).status,
      data.patch.assignee ? 403 : 400,
    );
  f.state.commit = "different-source";
  const caps = (await f.request("/session")).data.capabilities;
  assert.equal(caps["issues.update"].available, false);
  assert.equal(caps["issues.update"].state, "unverified");
  const denied = await f.request(`/issues/${I}`, {
    method: "PATCH",
    data: { patch: { priority: "high" }, intent: "allow_execution" },
  });
  assert.equal(denied.data.code, "UNVERIFIED");
  assert.equal(denied.data.outcome, "not_submitted");
  assert.equal(f.state.submissions, 0);
  assert.equal((await f.request("/issues")).status, 200);
});

for (const operation of [
  "agent-create",
  "agent-profile",
  "instructions",
  "issue-create",
  "issue-update",
  "comment",
])
  for (const fault of ["lost", "5xx", "malformed", "wrong-shape", "cancelled"])
    test(`Paperclip ${operation} ${fault}: one persisted native write, unknown, no replay`, async (t) => {
      const f = await setup(t);
      let route, method, data;
      const profile = {
        name: "One changed name",
        description: "Changed description",
      };
      if (operation === "agent-create") {
        route = "/agents";
        method = "POST";
        data = {
          profile: { ...profile, instructions: "New role" },
          configuration: {
            formId: "paperclip-process-v1",
            values: { command: "fixture-only", arguments: "[]" },
          },
          intent: "allow_execution",
        };
      }
      if (operation === "agent-profile") {
        route = `/agents/${A}`;
        method = "PATCH";
        data = { ...profile, intent: "allow_execution" };
      }
      if (operation === "instructions") {
        const current = (await f.request(`/agents/${A}`)).data;
        route = `/agents/${A}`;
        method = "PATCH";
        data = {
          name: current.name,
          description: current.description,
          instructions: "Changed entry",
          instructionsVersion: current.instructionsVersion,
          intent: "allow_execution",
        };
      }
      if (operation === "issue-create") {
        route = "/issues";
        method = "POST";
        data = {
          title: "One created Issue",
          description: "Body",
          projectId: null,
          intent: "allow_execution",
        };
      }
      if (operation === "issue-update") {
        route = `/issues/${I}`;
        method = "PATCH";
        data = {
          patch: { status: "todo", assignee: { kind: "agent", id: A } },
          intent: "allow_execution",
        };
      }
      if (operation === "comment") {
        f.state.issues[0].assigneeAgentId = A;
        f.state.issues[0].assigneeUserId = null;
        route = `/issues/${I}/comments`;
        method = "POST";
        data = { content: "One recorded comment", intent: "allow_execution" };
      }
      f.state.fault = fault;
      const result = await f.request(route, { method, data });
      assert.equal(result.data.outcome, "unknown");
      assert.equal(f.state.submissions, 1);
      assert.equal(f.state.writes.length, 1);
      const writes = f.state.writes[0];
      assert(!JSON.stringify(writes.data).includes("suppress_"));
      f.state.fault = "";
      if (operation === "agent-create")
        assert.equal((await f.request("/agents")).data.items.length, 2);
      if (operation === "agent-profile")
        assert.equal((await f.request(`/agents/${A}`)).data.name, profile.name);
      if (operation === "instructions")
        assert.equal(
          (await f.request(`/agents/${A}`)).data.instructions,
          "Changed entry",
        );
      if (operation === "issue-create")
        assert.equal((await f.request("/issues")).data.items.length, 2);
      if (operation === "issue-update")
        assert.equal((await f.request(`/issues/${I}`)).data.status, "todo");
      if (operation === "comment")
        assert.equal(
          (await f.request(`/issues/${I}/comments`)).data.items.filter(
            (c) => c.content === data.content,
          ).length,
          1,
        );
      assert.equal(f.state.writes.length, 1);
      assert.equal(f.state.hires, operation === "agent-create" ? 1 : 0);
      assert.equal(
        f.state.executions,
        ["issue-update", "comment"].includes(operation) ? 1 : 0,
      );
    });

test("Paperclip instructions save independently with a resource/session-bound version and native CAS", async (t) => {
  const f = await setup(t);
  let current = (await f.request(`/agents/${A}`)).data;
  const patch = {
    name: current.name,
    description: current.description,
    instructions: "New version",
    instructionsVersion: current.instructionsVersion,
    intent: "allow_execution",
  };
  const combined = await f.request(`/agents/${A}`, {
    method: "PATCH",
    data: { ...patch, name: "Also change name" },
  });
  assert.equal(combined.status, 400);
  assert.equal(f.state.submissions, 0);
  const result = await f.request(`/agents/${A}`, {
    method: "PATCH",
    data: patch,
  });
  assert.equal(result.data.outcome, "committed");
  assert.equal(result.data.value.instructions, "New version");
  assert.equal(f.state.writes.length, 1);
  assert.equal(f.state.executions, 0);
  const stale = await f.request(`/agents/${A}`, {
    method: "PATCH",
    data: { ...patch, instructions: "Old editor overwrites new version" },
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.outcome, "not_submitted");
  assert.equal(f.state.writes.length, 1);
  current = (await f.request(`/agents/${A}`)).data;
  f.state.beforeWrite = () => {
    f.state.instructionRevision = "88888888-8888-4888-8888-888888888888";
  };
  const raced = await f.request(`/agents/${A}`, {
    method: "PATCH",
    data: {
      ...patch,
      instructions: "CAS race",
      instructionsVersion: current.instructionsVersion,
    },
  });
  assert.equal(raced.status, 409);
  assert.equal(raced.data.outcome, "not_submitted");
  assert.equal(f.state.writes.length, 1);
  f.state.beforeWrite = null;
  const next = await f.login(f.auth.cookie);
  const old = await f.request(`/agents/${A}`, {
    method: "PATCH",
    cookie: next.cookie,
    identity: next.identity,
    data: { ...patch, instructions: "Different session" },
  });
  assert.equal(old.status, 400);
  assert.equal(f.state.writes.length, 1);
});

test("Paperclip version changes during preflight and native permission rejection never submit a replay", async (t) => {
  const f = await setup(t);
  let reads = 0;
  f.state.onHealth = () => {
    if (++reads === 2) f.state.commit = "changed-mid-request";
  };
  const data = { patch: { priority: "high" }, intent: "allow_execution" };
  const stopped = await f.request(`/issues/${I}`, { method: "PATCH", data });
  assert.equal(stopped.data.outcome, "not_submitted");
  assert.equal(f.state.submissions, 0);
  f.state.onHealth = null;
  f.state.commit = (
    await import("../server/providers/paperclip/transport.mjs")
  ).PAPERCLIP_SOURCE_COMMIT;
  f.state.rejectWrite = 403;
  const rejected = await f.request(`/issues/${I}`, { method: "PATCH", data });
  assert.equal(rejected.status, 403);
  assert.equal(rejected.data.outcome, "not_submitted");
  assert.equal(f.state.submissions, 1);
  assert.equal(f.state.writes.length, 0);
});

test("Paperclip comment paging verifies its native anchor and never treats a deleted cursor as completed history", async (t) => {
  const f = await setup(t);
  f.state.comments = Array.from({ length: 51 }, (_, i) => ({
    ...f.state.comments[0],
    id: `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`,
    body: `Comment ${i}`,
  }));
  const first = (await f.request(`/issues/${I}/comments`)).data;
  assert.equal(first.items.length, 50);
  assert.equal(first.total, null);
  assert(first.nextCursor);
  const next = (
    await f.request(
      `/issues/${I}/comments?cursor=${encodeURIComponent(first.nextCursor)}`,
    )
  ).data;
  assert.equal(next.items.length, 1);
  assert.equal(next.nextCursor, null);
  f.state.comments = f.state.comments.filter(
    (c) => c.id !== first.items.at(-1).id,
  );
  const missing = await f.request(
    `/issues/${I}/comments?cursor=${encodeURIComponent(first.nextCursor)}`,
  );
  assert.equal(missing.status, 404);
  assert.equal(missing.data.outcome, "not_submitted");
  assert.equal(f.state.submissions, 0);
});

test("Paperclip provider configuration and non-versioned/external instructions fail closed without writes", async (t) => {
  const f = await setup(t);
  const profile = { name: "Configured Agent", description: "Description" };
  for (const configuration of [
    { formId: "multica-agent-v1", values: {} },
    {
      formId: "paperclip-process-v1",
      values: { command: "fixture", arguments: "not-json" },
    },
    {
      formId: "paperclip-process-v1",
      values: { command: "fixture", arguments: "[]", runtime_id: "injected" },
    },
  ]) {
    const result = await f.request("/agents", {
      method: "POST",
      data: { profile, configuration, intent: "allow_execution" },
    });
    assert.equal(result.status, 400);
    assert.equal(result.data.outcome, "not_submitted");
  }
  const revision = f.state.instructionRevision;
  for (const condition of [
    "external",
    "unversioned",
    "legacy",
    "wrong-path",
    "denied",
  ]) {
    f.state.instructionMode = condition === "external" ? "external" : "managed";
    f.state.instructionRevision = condition === "unversioned" ? null : revision;
    f.state.legacyInstructions = condition === "legacy";
    f.state.instructionPath =
      condition === "wrong-path" ? "different.md" : null;
    f.state.instructionsDenied = condition === "denied";
    const current = (await f.request(`/agents/${A}`)).data;
    assert.equal(current.instructionsEditable, false, condition);
    if (["wrong-path", "denied"].includes(condition)) {
      assert.equal(current.instructions, null);
      assert(current.instructionsReadReason);
      continue;
    }
    const change = await f.request(`/agents/${A}`, {
      method: "PATCH",
      data: {
        name: current.name,
        description: current.description,
        instructions: "Do not overwrite unsupported file",
        instructionsVersion: current.instructionsVersion,
        intent: "allow_execution",
      },
    });
    assert.equal(change.status, 422, condition);
  }
  assert.equal(f.state.submissions, 0);
});

test("Paperclip unavailable or denied health keeps core reads but never submits writes", async (t) => {
  const f = await setup(t);
  for (const status of [403, 503]) {
    f.state.healthStatus = status;
    const session = await f.request("/session");
    assert.equal(session.status, 200);
    assert.equal(
      session.data.capabilities["agents.update"].state,
      "unverified",
    );
    assert.equal((await f.request(`/agents/${A}`)).status, 200);
    assert.equal((await f.request(`/issues/${I}`)).status, 200);
    const result = await f.request(`/issues/${I}/comments`, {
      method: "POST",
      data: { content: "Must not submit", intent: "allow_execution" },
    });
    assert.equal(result.data.code, "UNVERIFIED");
    assert.equal(result.data.outcome, "not_submitted");
  }
  assert.equal(f.state.submissions, 0);
});

test("Paperclip instruction version cannot cross a connection even when all native IDs are identical", async (t) => {
  const a = await setup(t, "paperclip", { connectionId: "first-connection" }),
    b = await setup(t, "paperclip", { connectionId: "second-connection" });
  const one = (await a.request(`/agents/${A}`)).data;
  const denied = await b.request(`/agents/${A}`, {
    method: "PATCH",
    data: {
      name: one.name,
      description: one.description,
      instructions: "Other connection must not accept the token",
      instructionsVersion: one.instructionsVersion,
      intent: "allow_execution",
    },
  });
  assert.equal(denied.status, 400);
  assert.equal(a.state.writes.length, 0);
  assert.equal(b.state.writes.length, 0);
  a.state.expired = true;
  assert.equal((await a.request("/bootstrap")).status, 401);
  assert.equal((await b.request("/bootstrap")).status, 200);
});
