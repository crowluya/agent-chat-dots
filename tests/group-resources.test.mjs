import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { GroupStore } from "../server/groups.mjs";
import {
  validateGroupResources,
  bindNativeResources,
} from "../server/group-resources.mjs";
import {
  buildContext,
  bytes,
  CONTEXT_BYTES,
} from "../server/group-context.mjs";
const I = "11111111-1111-4111-8111-111111111111";
const example = () => ({
  repository: {
    url: "git@github.com:owner/project.git",
    branch: "main",
    local_path: "/projects/project",
    runtime_id: "r",
  },
  artifacts: {
    local_path: "/deliveries/project",
    runtime_id: "r",
    public_base_url: "https://files.example.test/project/",
  },
  credentials: [
    {
      label: "GitHub PAT",
      file_path: "/config/github.env",
      runtime_id: "r",
      env_vars: ["GH_TOKEN"],
      issue_id: I,
    },
    {
      label: "Vercel",
      file_path: "/config/vercel.env",
      runtime_id: "r",
      env_vars: ["VERCEL_TOKEN"],
      issue_id: "",
    },
    {
      label: "DataForSEO",
      file_path: "/config/seo.env",
      runtime_id: "r",
      env_vars: ["DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"],
      issue_id: "",
    },
  ],
  issues: [{ id: I, purpose: "工具库凭据入口" }],
});
async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "group-resources-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new GroupStore(path.join(dir, "groups.json")),
    calls = [],
    native = [];
  let denied = false,
    lost = false;
  const upstream = async (endpoint, init) => {
    calls.push({ endpoint, method: init?.method || "GET" });
    if (denied && endpoint.startsWith("/api/issues/"))
      throw Object.assign(Error("denied"), { status: 403 });
    if (endpoint === "/api/agents") return [{ id: "a", runtime_id: "r" }];
    if (endpoint === "/api/runtimes")
      return [{ id: "r", daemon_id: "machine", name: "Mac" }];
    if (endpoint === `/api/issues/${I}`)
      return {
        id: I,
        workspace_id: "w",
        title: "Reference",
        description: "A secret body that must never be copied to group config",
      };
    if (endpoint === "/api/projects") return { projects: [{ id: "p" }] };
    if (endpoint === "/api/projects/p") return { id: "p" };
    if (endpoint.startsWith("/api/issues?")) return { issues: [], total: 0 };
    if (endpoint === "/api/projects/p/resources") {
      if (init) {
        const resource = {
          id: `resource-${native.length}`,
          ...JSON.parse(init.body),
        };
        native.push(resource);
        if (lost && resource.resource_type === "local_directory") {
          lost = false;
          throw Error("lost response after native write");
        }
        return resource;
      }
      return { resources: structuredClone(native) };
    }
    if (
      endpoint.startsWith("/api/projects/p/resources/") &&
      init?.method === "PUT"
    ) {
      const resource = native.find((r) => endpoint.endsWith("/" + r.id));
      Object.assign(resource, JSON.parse(init.body));
      return structuredClone(resource);
    }
    throw Object.assign(Error("unexpected " + endpoint), { status: 404 });
  };
  const call = (method, endpoint, data = {}, user = "u", workspace = "w") =>
    store.handle({ method, endpoint, data, user, workspace, upstream });
  const group = (
    await call("POST", "/app/groups", {
      title: "Group",
      agent_ids: ["a"],
      project_ids: ["p"],
    })
  ).data;
  return {
    group,
    store,
    call,
    upstream,
    calls,
    native,
    deny: () => (denied = true),
    lose: () => (lost = true),
    endpoint: `/app/groups/${group.id}`,
  };
}

test("group resource references persist across reloads, isolate actors, and omit Issue bodies", async (t) => {
  const f = await fixture(t);
  const saved = (
    await f.call("PATCH", f.endpoint, {
      resources: example(),
      expected_revision: 1,
    })
  ).data;
  assert.equal(
    saved.resources.repository.url,
    "https://github.com/owner/project",
  );
  assert.equal(
    saved.resources.credentials[2].env_vars[1],
    "DATAFORSEO_PASSWORD",
  );
  assert(!JSON.stringify(saved).includes("secret body"));
  assert.deepEqual((await f.call("GET", "/app/groups", {}, "other")).data, []);
  const reloaded = new GroupStore(f.store.file);
  assert.deepEqual(
    (
      await reloaded.handle({
        endpoint: f.endpoint,
        method: "GET",
        data: {},
        user: "u",
        workspace: "w",
        upstream: f.upstream,
      })
    ).data.resources,
    saved.resources,
  );
  assert(f.calls.every((c) => c.method === "GET"));
  await f.call("PATCH", f.endpoint, {
    status: "archived",
    expected_revision: 2,
  });
  assert.deepEqual(
    (await f.call("GET", f.endpoint)).data.resources,
    saved.resources,
  );
});

test("invalid paths, secret values, foreign references and stale writes fail without modifying settings", async (t) => {
  const f = await fixture(t);
  const bad = [
    { ...example(), token: "not allowed" },
    {
      ...example(),
      credentials: [
        { ...example().credentials[0], env_vars: ["GH_TOKEN=value"] },
      ],
    },
    {
      ...example(),
      repository: {
        ...example().repository,
        url: "https://token@github.com/owner/repo",
      },
    },
    {
      ...example(),
      repository: { ...example().repository, local_path: "/foo/../private" },
    },
    {
      ...example(),
      repository: { ...example().repository, runtime_id: "unknown" },
    },
    {
      ...example(),
      artifacts: {
        ...example().artifacts,
        public_base_url: "https://files.test/?token=x",
      },
    },
    {
      ...example(),
      credentials: [
        { ...example().credentials[0], file_path: "ghp_" + "a".repeat(40) },
      ],
    },
  ];
  for (const resources of bad)
    await assert.rejects(
      f.call("PATCH", f.endpoint, { resources, expected_revision: 1 }),
      (e) => e.status === 400,
    );
  await assert.rejects(
    f.call("PATCH", f.endpoint, { resources: example(), expected_revision: 0 }),
    (e) => e.status === 409,
  );
  f.deny();
  await assert.rejects(
    f.call("PATCH", f.endpoint, { resources: example(), expected_revision: 1 }),
    (e) => e.status === 403,
  );
  assert.equal((await f.call("GET", f.endpoint)).data.revision, 1);
  assert.equal((await f.call("GET", f.endpoint)).data.resources, undefined);
});

test("explicit project binding uses daemon identity and in_place; retry after lost native success reconciles", async (t) => {
  const f = await fixture(t);
  await f.call("PATCH", f.endpoint, {
    resources: example(),
    expected_revision: 1,
  });
  f.lose();
  await assert.rejects(
    f.call("POST", f.endpoint + "/bind-resources", {
      project_id: "p",
      expected_revision: 2,
    }),
    /lost response/,
  );
  assert.equal(f.native.length, 2);
  assert.equal((await f.call("GET", f.endpoint)).data.resource_binding, null);
  const bound = (
    await f.call("POST", f.endpoint + "/bind-resources", {
      project_id: "p",
      expected_revision: 2,
    })
  ).data;
  assert.equal(f.native.length, 2);
  assert.equal(bound.resource_binding.daemon_id, "machine");
  assert.equal(
    f.native.find((r) => r.resource_type === "local_directory").resource_ref
      .execution_mode,
    "in_place",
  );
  assert.equal(
    f.native.find((r) => r.resource_type === "github_repo").resource_ref.ref,
    "main",
  );
  await assert.rejects(
    f.call("POST", f.endpoint + "/bind-resources", {
      project_id: "p",
      expected_revision: 2,
    }),
    (e) => e.status === 409,
  );
});

test("native directory conflicts and unlinked projects never overwrite existing project resources", async (t) => {
  const f = await fixture(t);
  const resources = await validateGroupResources(example(), f.upstream, "w");
  f.native.push({
    id: "existing",
    resource_type: "local_directory",
    resource_ref: { daemon_id: "machine", local_path: "/existing/project" },
  });
  const count = f.calls.length;
  await assert.rejects(
    bindNativeResources({ ...f.group, resources }, "p", f.upstream),
    (e) => e.status === 409,
  );
  assert(f.calls.slice(count).every((c) => c.method === "GET"));
  await assert.rejects(
    bindNativeResources({ ...f.group, resources }, "other", f.upstream),
    (e) => e.status === 400,
  );
});

test("resource packet preserves exact directories and Issue references with bounded context, not full documents or token values", async (t) => {
  const f = await fixture(t);
  const resources = await validateGroupResources(example(), f.upstream, "w");
  const result = buildContext({
    group: { ...f.group, resources, members: [{ id: "a", runtime_id: "r" }] },
    issue: "archive",
    recent: Array.from({ length: 8 }, (_, i) => ({
      seq: i + 1,
      content: "历史".repeat(4000),
      role: "assistant",
    })),
    related: [],
    recipient: "a",
  });
  assert.equal(
    result.context.resources.repository.local_path,
    "/projects/project",
  );
  assert.equal(result.context.resources.credentials[0].issue_id, I);
  assert.equal(result.context.recipient_runtime_id, "r");
  assert(bytes(result.context) <= CONTEXT_BYTES);
  assert(!result.prompt.includes("secret body"));
  assert.match(result.prompt, /禁止把值打印/);
});

test("unlinking a project invalidates only the local binding receipt, retaining native shared resources", async (t) => {
  const f = await fixture(t);
  await f.call("PATCH", f.endpoint, {
    resources: example(),
    expected_revision: 1,
  });
  const bound = (
    await f.call("POST", f.endpoint + "/bind-resources", {
      project_id: "p",
      expected_revision: 2,
    })
  ).data;
  const before = f.calls.filter((c) => c.method !== "GET").length;
  const same = (
    await f.call("PATCH", f.endpoint, {
      resources: bound.resources,
      expected_revision: 3,
    })
  ).data;
  assert.deepEqual(
    same.resource_binding,
    bound.resource_binding,
    "saving identical references keeps a verified binding",
  );
  const unlinked = (
    await f.call("PATCH", f.endpoint, { project_ids: [], expected_revision: 4 })
  ).data;
  assert.equal(unlinked.resource_binding, null);
  assert.equal(f.native.length, 2);
  assert.equal(f.calls.filter((c) => c.method !== "GET").length, before);
});
test("changing referenced resources clears a stale binding and another active project never receives that receipt", async (t) => {
  const f = await fixture(t);
  await f.call("PATCH", f.endpoint, {
    resources: example(),
    expected_revision: 1,
  });
  const bound = (
    await f.call("POST", f.endpoint + "/bind-resources", {
      project_id: "p",
      expected_revision: 2,
    })
  ).data;
  const packet = (project) =>
    buildContext({
      group: bound,
      issue: "record",
      memory: { through: 0, items: [] },
      pinned: "",
      recent: [],
      related: [],
      through: 0,
      recipient: "a",
      project,
    }).context;
  assert.equal(packet("p").resource_binding.project_id, "p");
  assert.equal(packet("q").resource_binding, null);
  const changed = (
    await f.call("PATCH", f.endpoint, {
      resources: {
        ...bound.resources,
        repository: { ...bound.resources.repository, branch: "next" },
      },
      expected_revision: 3,
    })
  ).data;
  assert.equal(changed.resource_binding, null);
});
