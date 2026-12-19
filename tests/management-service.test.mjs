import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createGateway } from "../server/gateway.mjs";
import { ManagementService } from "../server/management-service/index.mjs";
import {
  W,
  A,
  I,
  stamp,
  nativeFixture,
  MinimalManagementProvider,
  listen,
  close,
} from "./helpers/management-fixture.mjs";

async function setup(t, provider) {
  const dir = await mkdtemp(path.join(tmpdir(), "management-contract-"));
  const native = nativeFixture(),
    upstream = await listen(native.server);
  const gateway = createGateway({
    upstream,
    managementProvider: provider,
    connectionId: "connection:one",
    storePath: path.join(dir, "groups.json"),
  });
  const base = await listen(gateway);
  t.after(async () => {
    await close(gateway);
    await gateway.gatewayClosed;
    await close(native.server);
    await rm(dir, { recursive: true, force: true });
  });
  async function login(previousCookie) {
    const response = await fetch(base + "/app/login/pat", {
      method: "POST",
      headers: {
        "X-Agent-Chat": "1",
        "Content-Type": "application/json",
        ...(previousCookie ? { Cookie: previousCookie } : {}),
      },
      body: JSON.stringify({ token: "mul_fixture" }),
    });
    const value = await response.json();
    assert.equal(response.status, 200);
    return {
      cookie: response.headers.get("set-cookie").split(";")[0],
      identity: value.identity,
    };
  }
  const auth = await login();
  const request = async (
    route,
    {
      method = "GET",
      data,
      scopeId = W,
      identity = auth.identity,
      cookie = auth.cookie,
    } = {},
  ) => {
    const response = await fetch(base + "/app/management" + route, {
      method,
      headers: {
        Cookie: cookie,
        "X-Agent-Chat": "1",
        "Content-Type": "application/json",
        "X-Workspace-ID": scopeId,
        "X-Management-Session": identity.generation,
      },
      ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
    });
    return {
      status: response.status,
      data: await response.json(),
      headers: response.headers,
    };
  };
  return { ...native, gateway, base, auth, request, login };
}

test("Multica issue options accept the v0.8.2 status catalog envelope", async (t) => {
  const { request, state } = await setup(t);
  state.version = "v0.8.2";
  state.issueStatuses = {
    statuses: [
      { key: "backlog", name: "Backlog", archived_at: null },
      { key: "custom-ready", name: "Ready", archived_at: null },
      { key: "old-status", name: "Old status", archived_at: stamp },
    ],
    categories: ["backlog", "todo"],
    total: 3,
  };

  const options = await request("/issue-options");
  assert.equal(options.status, 200);
  assert.deepEqual(options.data.statuses, [
    { value: "backlog", label: "Backlog" },
    { value: "custom-ready", label: "Ready" },
  ]);
  assert(options.data.assignees.some((assignee) => assignee.id === A));
  assert.equal((await request("/issues?status=backlog")).status, 200);
  assert.equal((await request("/issues?status=old-status")).status, 400);
  assert.deepEqual(state.writes, []);
  assert.equal(state.executions, 0);

  state.issueStatuses.statuses = [null];
  const malformed = await request("/issue-options");
  assert.equal(malformed.status, 502);
  assert.equal(malformed.data.code, "INVALID_RESPONSE");
});

test("issue and comment detail preserve only scoped attachment metadata", async (t) => {
  const { request, state } = await setup(t);
  const issueID = state.issues[0].id;
  const identifier = "SID-4242";
  state.issues[0].identifier = identifier;
  const photoID = "11111111-2222-4333-8444-555555555555";
  const reportID = "55555555-4444-4333-8222-111111111111";
  const photo = {
    id: photoID,
    filename: "截图.png",
    content_type: "image/png",
    size_bytes: 340,
    workspace_id: W,
    issue_id: issueID,
    url: "https://storage.invalid/private-object",
    download_url: "https://storage.invalid/?Signature=private",
  };
  state.issues[0].attachments = [
    photo,
    { ...photo, id: reportID, workspace_id: "foreign" },
    { ...photo, id: reportID, issue_id: "another-issue" },
    { ...photo, id: "../download" },
  ];
  state.comments = [
    {
      id: "comment",
      content: `[Report](attachment://${reportID})`,
      created_at: stamp,
      attachments: [
        {
          ...photo,
          id: reportID,
          filename: "report.md",
          content_type: "text/markdown",
          comment_id: "comment",
        },
        { ...photo, comment_id: "another-comment" },
      ],
    },
  ];
  assert.deepEqual((await request(`/issues/${identifier}`)).data.attachments, [
    {
      id: photoID,
      filename: "截图.png",
      contentType: "image/png",
      sizeBytes: 340,
    },
  ]);
  const comments = await request(`/issues/${identifier}/comments`);
  assert.deepEqual(comments.data.items[0].attachments, [
    {
      id: reportID,
      filename: "report.md",
      contentType: "text/markdown",
      sizeBytes: 340,
    },
  ]);
});

for (const backend of ["multica", "minimal"]) {
  test(`shared management contract: ${backend} list/detail/create/update/comments, capabilities and scope`, async (t) => {
    const fixture = await setup(
      t,
      backend === "minimal" ? new MinimalManagementProvider() : undefined,
    );
    const { request, state } = fixture;
    const session = await request("/session");
    assert.equal(session.data.identity.connectionId, "connection:one");
    assert.equal(session.data.scopes[0].id, W);
    assert(!JSON.stringify(session.data).includes("mul_fixture"));
    const bootstrap = await request("/bootstrap");
    assert.equal(bootstrap.status, 200);
    assert.equal(bootstrap.data.context.scopeId, W);
    const options = (await request("/issue-options")).data;
    assert(options.statuses.length > 0);
    assert(options.priorities.length > 0);
    assert(options.assignees.some((a) => a.kind === "agent"));
    const page = (await request("/issues")).data;
    assert.equal(page.items.length, 1);
    assert.equal(page.items[0].ref.kind, "issue");
    const id = page.items[0].id,
      endpoint = `/issues/${encodeURIComponent(id)}`;
    assert.equal((await request(endpoint)).data.id, id);
    const updated = await request(endpoint, {
      method: "PATCH",
      data: {
        patch: {
          status: options.statuses.at(-1).value,
          assignee: { kind: "agent", id: A },
        },
        intent: "management_only",
      },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.outcome, "committed");
    assert.equal(updated.data.execution, "not_requested");
    assert.equal((await request(endpoint)).data.assignee.id, A);
    const comment = await request(endpoint + "/comments", {
      method: "POST",
      data: { content: "one comment", intent: "management_only" },
    });
    assert.equal(comment.data.outcome, "committed");
    assert.equal(comment.data.value.content, "one comment");
    const comments = (await request(endpoint + "/comments")).data;
    assert.equal(comments.items.length, 1);
    assert.equal(comments.total, null);
    assert.equal(comments.items[0].ref.kind, "comment");
    const created = await request("/issues", {
      method: "POST",
      data: { title: "create once", description: "body", projectId: null },
    });
    assert.equal(created.data.outcome, "committed");
    assert.equal(created.data.value.assignee, null);
    assert.equal(
      (await request("/issues?search=no-match")).data.items.length,
      0,
    );
    assert.equal((await request("/issues?status=bogus")).status, 400);
    assert.equal(
      (
        await request(endpoint, {
          method: "PATCH",
          data: { patch: { status: "bogus" }, intent: "management_only" },
        })
      ).data.outcome,
      "not_submitted",
    );
    assert.equal(
      (
        await request(endpoint, {
          method: "PATCH",
          data: {
            patch: { assignee: { kind: "agent", id: "inaccessible" } },
            intent: "management_only",
          },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await request(endpoint, {
          method: "PATCH",
          data: {
            patch: { runtime_id: "injected" },
            intent: "management_only",
          },
        })
      ).status,
      400,
    );
    assert.equal((await request("/issues?connectionId=attacker")).status, 400);
    assert.equal(
      (await request("/issues", { scopeId: "other:scope" })).status,
      403,
    );
    assert.equal(
      (await request("/issues", { identity: { generation: "old" } })).status,
      409,
    );
    if (backend === "multica") {
      assert.equal(state.executions, 0);
      assert.equal(state.writes.length, 3);
      assert.deepEqual(state.writes[1].data.suppress_agent_ids, [A]);
    } else {
      const direct = await fetch(fixture.base + "/api/runtimes", {
        headers: { Cookie: fixture.auth.cookie, "X-Workspace-ID": W },
      });
      assert.equal(direct.status, 422);
      assert(!state.calls.some((c) => c.path === "/api/runtimes"));
    }
  });
}

test("unsupported capabilities and intents are rejected before native submission", async (t) => {
  const provider = new MinimalManagementProvider();
  provider.capabilities["comments.add"] = {
    available: false,
    reason: "read only",
  };
  provider.capabilities["issues.preventExecution"] = {
    available: false,
    reason: "cannot prevent execution",
  };
  const { request } = await setup(t, provider);
  const endpoint = "/issues/" + encodeURIComponent("opaque:issue/id");
  assert.equal(
    (
      await request(endpoint + "/comments", {
        method: "POST",
        data: { content: "must refuse", intent: "allow_execution" },
      })
    ).status,
    422,
  );
  const result = await request(endpoint, {
    method: "PATCH",
    data: { patch: { status: "finished" }, intent: "management_only" },
  });
  assert.equal(result.status, 422);
  assert.equal(result.data.outcome, "not_submitted");
  assert.equal(provider.issues.get("opaque:issue/id").status, "ready");
  assert.equal(provider.comments.length, 0);
});

for (const fault of ["lost", "cancelled", "5xx", "malformed", "wrong-shape"]) {
  test(`native ${fault} after commit returns unknown, one write and zero automatic replays`, async (t) => {
    const { request, state } = await setup(t);
    state.fault = fault;
    const result = await request(`/issues/${I}/comments`, {
      method: "POST",
      data: { content: "exactly once", intent: "management_only" },
    });
    assert.equal(result.data.outcome, "unknown");
    assert.equal(state.writes.length, 1);
    state.fault = "";
    assert.equal(
      (await request(`/issues/${I}/comments`)).data.items[0].content,
      "exactly once",
    );
    assert.equal(state.writes.length, 1);
    assert.equal(state.executions, 0);
  });
  for (const operation of ["create", "update"]) {
    test(`${operation}: ${fault} after commit never duplicates an Issue or dispatches an Agent`, async (t) => {
      const { request, state } = await setup(t);
      state.fault = fault;
      const result =
        operation === "create"
          ? await request("/issues", {
              method: "POST",
              data: {
                title: "only one new Issue",
                description: "",
                projectId: null,
              },
            })
          : await request(`/issues/${I}`, {
              method: "PATCH",
              data: {
                patch: { assignee: { kind: "agent", id: A }, status: "todo" },
                intent: "management_only",
              },
            });
      assert.equal(result.data.outcome, "unknown");
      assert.equal(state.writes.length, 1);
      state.fault = "";
      const page = (await request("/issues")).data;
      if (operation === "create")
        assert.equal(
          page.items.filter((i) => i.title === "only one new Issue").length,
          1,
        );
      else {
        assert.equal(page.items[0].assignee.id, A);
        assert.equal(page.items[0].status, "todo");
      }
      assert.equal(state.writes.length, 1);
      assert.equal(state.executions, 0);
    });
  }
}

test("management-only comments reject squad routing instead of silently starting an Agent", async (t) => {
  const { request, state } = await setup(t);
  for (const content of ["[team](mention://squad/squad)"]) {
    const result = await request(`/issues/${I}/comments`, {
      method: "POST",
      data: { content, intent: "management_only" },
    });
    assert.equal(result.data.code, "UNSUPPORTED_INTENT");
    assert.equal(result.data.outcome, "not_submitted");
  }
  state.issues[0].assignee_type = "squad";
  state.issues[0].assignee_id = "squad";
  assert.equal(
    (
      await request(`/issues/${I}/comments`, {
        method: "POST",
        data: { content: "no run", intent: "management_only" },
      })
    ).data.code,
    "UNSUPPORTED_INTENT",
  );
  assert.equal(state.writes.length, 0);
  assert.equal(state.executions, 0);
});

test("version drift does not veto an otherwise valid management mutation", async (t) => {
  const { request, state } = await setup(t);
  state.version = "v0.8.2";
  const result = await request("/issues", {
    method: "POST",
    data: { title: "new version", description: "", projectId: null },
  });
  assert.equal(result.status, 200);
  assert.equal(result.data.outcome, "committed");
  assert.equal(state.writes.length, 1);
});

test("authorization and authentication preflight failures never submit a mutation", async (t) => {
  const { request, state } = await setup(t);
  const create = () =>
    request("/issues", {
      method: "POST",
      data: { title: "reject", description: "", projectId: null },
    });
  state.version = "v0.8.2";
  state.denied = true;
  assert.equal((await create()).status, 403);
  state.denied = false;
  state.expired = true;
  const result = await create();
  assert.equal(result.status, 401);
  assert.equal(result.headers.get("set-cookie"), null);
  assert.equal(state.writes.length, 0);
});

test("opaque cursors are query/session bound, totals may be unknown, repeated or truncated pages stop", async (t) => {
  const { request, state, auth, login } = await setup(t);
  state.totalUnknown = true;
  state.issues = Array.from({ length: 51 }, (_, n) => ({
    ...state.issues[0],
    id: `issue-${n}`,
  }));
  const first = (await request("/issues")).data;
  assert.equal(first.total, null);
  assert(first.nextCursor);
  assert.equal(
    (await request(`/issues?cursor=${first.nextCursor}`)).data.items.length,
    1,
  );
  assert.equal(
    (await request(`/issues?search=changed&cursor=${first.nextCursor}`)).status,
    400,
  );
  state.repeated = true;
  assert.equal(
    (await request(`/issues?cursor=${first.nextCursor}`)).data.code,
    "PAGINATION_STALLED",
  );
  const newAuth = await login(auth.cookie);
  assert.equal(
    (await request(`/issues?cursor=${first.nextCursor}`, { ...newAuth }))
      .status,
    400,
  );
  assert.equal((await request("/issues")).status, 401);
  assert.equal(
    (
      await request("/issues", {
        cookie: newAuth.cookie,
        identity: auth.identity,
      })
    ).status,
    409,
  );
});

test("comment truncation and nonadvancing cursors remain visible without pretending completeness", async (t) => {
  const { request, state } = await setup(t);
  state.comments = [{ id: "comment", content: "one", created_at: stamp }];
  state.stalled = true;
  const first = (await request(`/issues/${I}/comments`)).data;
  assert(first.nextCursor);
  assert.equal(
    (await request(`/issues/${I}/comments?cursor=${first.nextCursor}`)).data
      .code,
    "PAGINATION_STALLED",
  );
  state.commentTruncated = true;
  const partial = (await request(`/issues/${I}/comments`)).data;
  assert.equal(partial.coverage, "partial");
  assert.equal(partial.nextCursor, null);
  assert(partial.warning);
});

test("connection and entity identity cannot collide and a cursor cannot cross connections or scopes", async () => {
  const provider = new MinimalManagementProvider();
  const first = new ManagementService({ provider, connectionId: "one:two" });
  const second = new ManagementService({ provider, connectionId: "one" });
  const binding = JSON.stringify([first.connectionId, "same", W, "issue", I]);
  const cursor = first.cursor(binding, { offset: 50 });
  assert.throws(() => second.decodeCursor(cursor, binding));
  assert.throws(() =>
    first.decodeCursor(
      cursor,
      JSON.stringify(["one", "two:same", W, "issue", I]),
    ),
  );
  const left = provider.ref(
    { connectionId: "one:two", scopeId: W },
    "issue",
    "same",
  );
  const right = provider.ref(
    { connectionId: "one", scopeId: W },
    "comment",
    "same",
  );
  assert.notDeepEqual(left, right);
});

test("management UI/client/service never import native DTOs, paths, or arbitrary transport", async () => {
  for (const filename of [
    "src/management-issues.tsx",
    "src/management-client.ts",
    "src/management-agents.tsx",
    "src/management-projects.tsx",
    "src/app-transport.ts",
    "contracts/management/index.ts",
    "server/management-service/index.mjs",
  ]) {
    const source = await readFile(filename, "utf8");
    assert(!source.includes("/api/"), filename);
    assert(
      !/from ["'].*(?:\/api|providers\/|live-chat|live-modules)["']/.test(
        source,
      ),
      filename,
    );
    assert(!source.includes("suppress_agent_ids"), filename);
  }
});

test("an old metrics subscription generation cannot attach using a newer session cookie", async (t) => {
  const f = await setup(t);
  const next = await f.login(f.auth.cookie);
  const before = f.state.calls.length;
  const response = await fetch(
    `${f.base}/app/generation-metrics/events?workspace_id=${W}&task_id=${I}&generation=${f.auth.identity.generation}`,
    {
      headers: { Cookie: next.cookie },
      signal: AbortSignal.timeout(2000),
    },
  );
  assert.equal(response.status, 409);
  assert.equal(f.state.calls.length, before);
});

for (const backend of ["multica", "minimal"]) {
  test(`shared Agent/Project application contract: ${backend}, independent profile and creation configuration`, async (t) => {
    const f = await setup(
      t,
      backend === "minimal" ? new MinimalManagementProvider() : undefined,
    );
    const initial = (await f.request("/bootstrap")).data;
    assert.equal(initial.agents.length, 1);
    assert.equal(initial.projects.length, 1);
    assert(!JSON.stringify(initial).includes("must-never-escape"));
    for (const value of initial.agents)
      for (const key of [
        "runtime_id",
        "permission_mode",
        "model",
        "max_concurrent_tasks",
        "runtimeId",
      ])
        assert(!Object.hasOwn(value, key));
    assert(!f.state.calls.some((c) => c.path === "/api/runtimes"));
    const agent = initial.agents[0],
      project = initial.projects[0];
    assert.equal(
      (await f.request(`/agents/${encodeURIComponent(agent.id)}`)).data.name,
      agent.name,
    );
    assert.equal(
      (await f.request(`/projects/${encodeURIComponent(project.id)}`)).data
        .title,
      project.title,
    );
    assert.equal((await f.request("/agents")).data.items[0].id, agent.id);
    assert.equal(
      (await f.request("/projects")).data.items[0].ref.kind,
      "project",
    );
    const profile = {
      name: "Updated name",
      description: "Profile description",
      instructions: "Explicit role instructions",
    };
    const result = await f.request(`/agents/${encodeURIComponent(agent.id)}`, {
      method: "PATCH",
      data: profile,
    });
    assert.equal(result.data.outcome, "committed");
    assert.equal(result.data.execution, "not_requested");
    assert.equal(result.data.value.instructions, profile.instructions);
    assert.equal(
      (await f.request(`/agents/${encodeURIComponent(agent.id)}`)).data.name,
      profile.name,
    );
    const before = f.state.writes.length;
    assert.equal(
      (
        await f.request(`/agents/${encodeURIComponent(agent.id)}`, {
          method: "PATCH",
          data: { ...profile, runtime_id: "injected" },
        })
      ).data.outcome,
      "not_submitted",
    );
    assert.equal(f.state.writes.length, before);
    if (backend === "multica")
      f.state.runtimes = [{ id: "native-runtime", name: "Runtime" }];
    const form = (await f.request("/agent-creation-form")).data;
    assert(form.fields.length > 0);
    const values = Object.fromEntries(
      form.fields.map((field) => [field.key, field.defaultValue]),
    );
    for (const field of form.fields)
      if (field.required && values[field.key] === "")
        values[field.key] = field.options[0].value;
    const created = await f.request("/agents", {
      method: "POST",
      data: {
        profile: { ...profile, name: "Created Agent" },
        configuration: { formId: form.id, values },
      },
    });
    assert.equal(created.data.outcome, "committed");
    assert.equal(created.data.value.name, "Created Agent");
    assert(!Object.hasOwn(created.data.value, "runtime_id"));
    const after = f.state.writes.length;
    assert.equal(
      (
        await f.request(`/projects/${encodeURIComponent(project.id)}`, {
          method: "PATCH",
          data: { title: "forbidden" },
        })
      ).status,
      422,
    );
    assert.equal(
      (
        await f.request("/projects", {
          method: "POST",
          data: { title: "forbidden" },
        })
      ).status,
      422,
    );
    assert.equal(f.state.writes.length, after);
    assert.equal(f.state.executions, 0);
    if (backend === "minimal") {
      assert.equal(project.issueCount, null);
      assert(
        !f.state.calls.some(
          (c) =>
            c.path.startsWith("/api/agents") ||
            c.path.startsWith("/api/projects") ||
            c.path === "/api/runtimes",
        ),
      );
    }
  });
}

const profile = {
  name: "One Agent",
  description: "Description",
  instructions: "Instruction",
};
const configuration = {
  formId: "multica-agent-v1",
  values: {
    runtimeId: "native-runtime",
    model: "",
    maxConcurrentTasks: 6,
    permission: "private",
  },
};
for (const operation of ["create", "profile", "configuration"])
  for (const fault of [
    "lost",
    "5xx",
    "malformed",
    "wrong-shape",
    "cancelled",
  ]) {
    test(`Agent ${operation} ${fault}: one write, unknown outcome, read reconciliation, zero execution`, async (t) => {
      const f = await setup(t);
      f.state.runtimes = [{ id: "native-runtime", name: "Runtime" }];
      f.state.fault = fault;
      const route =
        operation === "create"
          ? "/agents"
          : operation === "profile"
            ? `/agents/${A}`
            : `/../extensions/multica/agents/${A}/configuration`;
      const result = await f.request(route, {
        method: operation === "create" ? "POST" : "PATCH",
        data:
          operation === "create"
            ? { profile, configuration }
            : operation === "profile"
              ? profile
              : configuration,
      });
      assert.equal(result.data.outcome, "unknown");
      assert.equal(f.state.writes.length, 1);
      assert.equal(f.state.executions, 0);
      f.state.fault = "";
      const current = (await f.request("/bootstrap")).data;
      assert.equal(current.agents.length, operation === "create" ? 2 : 1);
      if (operation === "profile")
        assert.equal(current.agents[0].name, profile.name);
      assert.equal(f.state.writes.length, 1);
    });
  }

test("Multica field validation and extension capabilities reject before native submission", async (t) => {
  const f = await setup(t);
  f.state.runtimes = [{ id: "native-runtime", name: "Runtime" }];
  for (const values of [
    { ...configuration.values, runtime_id: "native-runtime" },
    { ...configuration.values, runtimeId: "forged" },
    { ...configuration.values, maxConcurrentTasks: 100 },
    { ...configuration.values, permission: "public" },
  ]) {
    const result = await f.request("/agents", {
      method: "POST",
      data: { profile, configuration: { ...configuration, values } },
    });
    assert.equal(result.data.outcome, "not_submitted");
    assert.equal(f.state.writes.length, 0);
  }
  const path = `/../extensions/multica/agents/${A}`;
  const archived = await f.request(path + "/lifecycle", {
    method: "POST",
    data: { action: "archive" },
  });
  assert.equal(archived.data.value.archivedAt, stamp);
  assert.equal(
    (
      await f.request(path + "/lifecycle", {
        method: "POST",
        data: { action: "restore" },
      })
    ).data.value.archivedAt,
    null,
  );
  f.state.agents[0].owner_id = "another-owner";
  assert.equal(
    (
      await f.request(path + "/configuration", {
        method: "PATCH",
        data: {
          ...configuration,
          values: { ...configuration.values, permission: "public_to" },
        },
      })
    ).status,
    403,
  );
  const provider = new MinimalManagementProvider();
  const other = await setup(t, provider);
  const before = other.state.calls.length;
  assert.equal((await other.request(path + "/configuration")).status, 422);
  assert.equal(other.state.calls.length, before);
});

test("core resource events normalize opaque IDs and keep native runtime/chat events in the extension", async () => {
  const { multicaEvents } =
    await import("../server/providers/multica/events.mjs");
  const ctx = {
    connectionId: "one",
    principalId: "member",
    scopeId: "scope",
    generation: "gen",
  };
  assert.deepEqual(multicaEvents({ type: "auth_ack" }, ctx), [
    { type: "connection.ready", context: ctx },
  ]);
  for (const kind of ["agent", "project", "issue", "comment"]) {
    const frames = multicaEvents(
      {
        type: `${kind}:updated`,
        payload: {
          [`${kind}_id`]: "opaque:entity/id",
          secret: "must-never-escape",
        },
      },
      ctx,
    );
    assert.deepEqual(frames, [
      {
        type: "resource.changed",
        context: ctx,
        resource: { kind, id: "opaque:entity/id" },
      },
    ]);
  }
  assert.deepEqual(multicaEvents({ type: "issue:deleted", payload: {} }, ctx), [
    {
      type: "resource.changed",
      context: ctx,
      resource: { kind: "issue", id: null },
    },
  ]);
  assert.equal(multicaEvents({ type: "runtime:status" }, ctx, false).length, 0);
  assert.equal(
    multicaEvents({ type: "chat:group_updated", payload: {} }, ctx)[0].type,
    "extension.event",
  );
});

test("application event stream is capability scoped and closes with its original session", async (t) => {
  const provider = new MinimalManagementProvider();
  provider.capabilities["resources.events"] = { available: true };
  let ended = false;
  provider.subscribe = async (ctx, send) => {
    send({
      type: "connection.ready",
      context: {
        connectionId: ctx.connectionId,
        principalId: ctx.principalId,
        scopeId: ctx.scopeId,
        generation: ctx.generation,
      },
    });
    return () => {
      ended = true;
    };
  };
  const f = await setup(t, provider);
  const response = await fetch(
    `${f.base}/app/management/events?workspace_id=${W}&generation=${f.auth.identity.generation}`,
    { headers: { Cookie: f.auth.cookie }, signal: AbortSignal.timeout(5000) },
  );
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  let text = "";
  while (!text.includes("connection.ready"))
    text += new TextDecoder().decode((await reader.read()).value);
  assert(text.includes(f.auth.identity.generation));
  const next = await f.login(f.auth.cookie);
  while (!(await reader.read()).done) {}
  assert(ended);
  const forbidden = await f.request("/events", { cookie: next.cookie });
  assert.equal(forbidden.status, 409);
});

test("group engines use concrete provider operations without native paths or header parsing", async () => {
  for (const filename of [
    "issue-groups",
    "groups",
    "group-directory",
    "group-resources",
    "group-automations",
  ]) {
    const source = await readFile(`server/${filename}.mjs`, "utf8");
    assert(!source.includes("/api/"), filename);
    assert(!source.includes("x-multica-next-before"), filename);
  }
});

test("Agent and Project bootstrap collect every page and cursors stay identity bound", async (t) => {
  const f = await setup(t);
  const original = f.state.agents[0],
    project = f.state.projects[0];
  f.state.agents = Array.from({ length: 205 }, (_, i) => ({
    ...original,
    id: `agent-${i}`,
    name: `Agent ${i}`,
  }));
  f.state.projects = Array.from({ length: 205 }, (_, i) => ({
    ...project,
    id: `project-${i}`,
    title: `Project ${i}`,
  }));
  const all = await f.request("/bootstrap");
  assert.equal(all.data.agents.length, 205);
  assert.equal(all.data.projects.length, 205);
  const first = (await f.request("/agents")).data;
  assert.equal(first.items.length, 100);
  const next = (
    await f.request(`/agents?cursor=${encodeURIComponent(first.nextCursor)}`)
  ).data;
  assert.equal(next.items[0].id, "agent-100");
  assert.equal(
    (
      await f.request(
        `/projects?cursor=${encodeURIComponent(first.nextCursor)}`,
      )
    ).status,
    400,
  );
  assert.equal(f.state.writes.length, 0);
  assert(!f.state.calls.some((c) => c.path === "/api/runtimes"));
});

test("Agent configuration cannot read or mutate a resource from a different scope", async (t) => {
  const f = await setup(t);
  f.state.agents[0].workspace_id = "foreign-scope";
  f.state.runtimes = [{ id: "native-runtime", name: "Runtime" }];
  const route = `/../extensions/multica/agents/${A}/configuration`;
  assert.equal((await f.request(route)).data.outcome, "not_submitted");
  assert.equal(
    (await f.request(route, { method: "PATCH", data: configuration })).data
      .outcome,
    "not_submitted",
  );
  assert.equal(f.state.writes.length, 0);
});

for (const kind of ["skills", "mcp-servers"])
  test(`Multica ${kind} binding uses validated concrete actions and confirms native state`, async (t) => {
    const f = await setup(t);
    const route = `/../extensions/multica/agents/${A}/bindings/${kind}`;
    const library = (await f.request(`/../extensions/multica/library/${kind}`))
      .data;
    assert.equal(library.length, 1);
    assert(!JSON.stringify(library).includes("secret"));
    const itemId = library[0].id;
    for (const [action, enabled] of [
      ["add", undefined],
      ["toggle", false],
      ["remove", undefined],
    ]) {
      const result = await f.request(route, {
        method: "POST",
        data: { action, itemId, enabled },
      });
      assert.equal(result.data.outcome, "committed");
      const current = (await f.request(route)).data;
      assert.equal(current.length, action === "remove" ? 0 : 1);
      if (action === "toggle") assert.equal(current[0].enabled, false);
    }
    assert.equal(f.state.writes.length, 3);
    assert.equal(f.state.executions, 0);
    f.state.fault = "wrong-shape";
    const uncertain = await f.request(route, {
      method: "POST",
      data: { action: "add", itemId },
    });
    assert.equal(uncertain.data.outcome, "unknown");
    assert.equal(f.state.writes.length, 4);
    assert.equal(f.state.bindings[kind].length, 1);
  });

test("native compatibility routes cannot bypass validated core or Agent configuration writes", async (t) => {
  const f = await setup(t);
  const before = f.state.calls.length;
  for (const route of [
    "/api/agents",
    `/api/agents/${A}`,
    `/api/agents/${A}/archive`,
    "/api/issues",
    `/api/issues/${I}/comments`,
    "/api/projects",
  ]) {
    const result = await fetch(f.base + route, {
      method: "POST",
      headers: {
        Cookie: f.auth.cookie,
        "X-Agent-Chat": "1",
        "X-Workspace-ID": W,
      },
      body: JSON.stringify({
        runtime_id: "injected",
        env: { secret: "must-not-submit" },
      }),
    });
    assert.equal(result.status, 404);
  }
  assert.equal(f.state.calls.length, before);
  assert.equal(f.state.writes.length, 0);
});
