import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { PAPERCLIP_SOURCE_COMMIT } from "../../server/providers/paperclip/transport.mjs";
import { W, A, I, stamp } from "./management-fixture.mjs";
export const P = "44444444-4444-4444-8444-444444444444";
export const U = "paperclip-board-user";
export function paperclipFixture() {
  const state = {
    calls: [],
    writes: [],
    submissions: 0,
    rejectWrite: 0,
    instructionRevision: "77777777-7777-4777-8777-777777777777",
    instructionMode: "managed",
    createdAgentInstructions: new Map(),
    legacyInstructions: false,
    executions: 0,
    hires: 0,
    expired: false,
    denied: false,
    foreign: false,
    repeated: false,
    instructionsDenied: false,
    fault: "",
    commit: PAPERCLIP_SOURCE_COMMIT,
    mode: "authenticated",
    authSource: "board_key",
    userId: U,
    agents: [
      {
        id: A,
        companyId: W,
        name: "Paperclip Agent",
        capabilities: "Research and review",
        status: "idle",
        role: "general",
        adapterType: "process",
        adapterConfig: {
          command: "fixture-only",
          env: { SECRET: "must-never-escape" },
        },
        runtimeConfig: { private: "must-never-escape" },
        createdByUserId: U,
        createdAt: stamp,
        updatedAt: stamp,
      },
    ],
    projects: [
      {
        id: P,
        companyId: W,
        name: "Paperclip Project",
        description: "Native company project",
        status: "in_progress",
        workspaces: [{ cwd: "/private/native/path" }],
        createdAt: stamp,
        updatedAt: stamp,
      },
    ],
    issues: [
      {
        id: I,
        companyId: W,
        projectId: P,
        identifier: "PAP-1",
        title: "Paperclip issue",
        description: "Native issue body",
        status: "backlog",
        priority: "medium",
        assigneeAgentId: null,
        assigneeUserId: U,
        createdAt: stamp,
        updatedAt: stamp,
      },
    ],
    comments: [
      {
        id: "66666666-6666-4666-8666-666666666666",
        companyId: W,
        issueId: I,
        body: "Native comment body",
        authorType: "user",
        authorUserId: U,
        authorAgentId: null,
        createdAt: stamp,
      },
    ],
    instructions: "Paperclip managed entry instructions",
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture"),
      path = url.pathname;
    state.calls.push({
      path,
      query: url.search,
      method: req.method,
      auth: req.headers.authorization,
      workspace: req.headers["x-workspace-id"],
      cookie: req.headers.cookie,
    });
    const send = (status, value) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (
      state.expired ||
      req.headers.authorization !== "Bearer fixture-board-key"
    )
      return send(401, { error: "Board authentication required" });
    if (path === "/api/auth/get-session")
      return send(200, {
        session: {
          id: `paperclip:${state.authSource}:${state.userId}`,
          userId: state.userId,
        },
        user: {
          id: state.userId,
          name: "Board fixture user",
          email: "same@example.test",
        },
      });
    if (path === "/api/health") {
      state.onHealth?.();
      if (state.healthStatus)
        return send(state.healthStatus, { error: "Health unavailable" });
      return send(200, {
        status: "ok",
        commit: state.commit,
        version: "2026.fixture",
        deploymentMode: state.mode,
      });
    }
    if (path === "/api/companies")
      return send(
        200,
        state.denied
          ? []
          : [{ id: W, name: "Paperclip company", urlKey: "paperclip-company" }],
      );
    if (state.denied) return send(403, { error: "Company access denied" });
    const rows = (values) =>
      state.foreign
        ? values.map((r) => ({ ...r, companyId: "foreign-company" }))
        : values;
    if (req.method === "GET") {
      if (path === `/api/companies/${W}/agents`)
        return send(200, rows(state.agents));
      if (path === `/api/companies/${W}/projects`)
        return send(200, rows(state.projects));
      if (path === `/api/companies/${W}/user-directory`)
        return send(200, {
          users: [
            {
              principalId: U,
              status: "active",
              user: {
                id: U,
                name: "Board fixture user",
                secret: "must-never-escape",
              },
            },
          ],
        });
      if (path === `/api/companies/${W}/issues`) {
        const offset = state.repeated
            ? 0
            : Number(url.searchParams.get("offset") || 0),
          limit = Number(url.searchParams.get("limit") || 50);
        return send(
          200,
          rows(
            state.issues
              .filter(
                (r) =>
                  (!url.searchParams.get("q") ||
                    r.title.includes(url.searchParams.get("q"))) &&
                  (!url.searchParams.get("status") ||
                    r.status === url.searchParams.get("status")) &&
                  (!url.searchParams.get("projectId") ||
                    r.projectId === url.searchParams.get("projectId")),
              )
              .slice(offset, offset + limit),
          ),
        );
      }
      const agent = state.agents.find((a) =>
        path.startsWith(`/api/agents/${a.id}`),
      );
      if (agent) {
        if (path.endsWith("/instructions-bundle"))
          return state.instructionsDenied
            ? send(403, { error: "instruction permission denied" })
            : send(200, {
                agentId: agent.id,
                companyId: W,
                mode: state.instructionMode,
                legacyPromptTemplateActive: state.legacyInstructions,
                entryFile: "AGENTS.md",
                files: [],
              });
        if (path.endsWith("/instructions-bundle/file"))
          return send(200, {
            path: state.instructionPath || "AGENTS.md",
            content:
              agent.id === A
                ? state.instructions
                : state.createdAgentInstructions.get(agent.id)?.content || "",
            revision: {
              id:
                agent.id === A
                  ? state.instructionRevision
                  : state.createdAgentInstructions.get(agent.id)?.revision,
            },
            binary: false,
          });
        return send(200, rows([agent])[0]);
      }
      const project = state.projects.find(
        (p) => path === `/api/projects/${p.id}`,
      );
      if (project) return send(200, rows([project])[0]);
      const comment = state.comments.find(
        (c) => path === `/api/issues/${c.issueId}/comments/${c.id}`,
      );
      if (comment) return send(200, rows([comment])[0]);
      const issue = state.issues.find(
        (i) =>
          path === `/api/issues/${i.id}` ||
          path === `/api/issues/${i.id}/comments`,
      );
      if (issue) {
        if (path.endsWith("/comments")) {
          const after = url.searchParams.get("after"),
            start = state.repeated
              ? 0
              : after
                ? state.comments.findIndex((c) => c.id === after) + 1
                : 0;
          return send(
            200,
            rows(
              state.comments
                .filter((c) => c.issueId === issue.id)
                .slice(
                  start,
                  start + Number(url.searchParams.get("limit") || 50),
                ),
            ),
          );
        }
        return send(200, rows([issue])[0]);
      }
      return send(404, { error: "not found" });
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const data = JSON.parse(raw || "{}");
    state.submissions++;
    state.beforeWrite?.();
    if (state.rejectWrite)
      return send(state.rejectWrite, { error: "rejected before commit" });
    const agent = state.agents.find(
      (a) =>
        path === `/api/agents/${a.id}` ||
        path === `/api/agents/${a.id}/instructions-bundle/file`,
    );
    const issue = state.issues.find(
      (i) =>
        path === `/api/issues/${i.id}` ||
        path === `/api/issues/${i.id}/comments`,
    );
    let result;
    if (path === `/api/companies/${W}/agents` && req.method === "POST") {
      result = {
        id: randomUUID(),
        companyId: W,
        createdByUserId: U,
        status: "idle",
        createdAt: stamp,
        updatedAt: stamp,
        ...data,
      };
      state.agents.push(result);
      state.createdAgentInstructions.set(result.id, {
        content:
          data.instructionsBundle?.files?.["AGENTS.md"] ||
          "Native default instructions",
        revision: randomUUID(),
      });
      state.hires++;
    } else if (agent && path.endsWith("/instructions-bundle/file")) {
      if (
        data.path !== "AGENTS.md" ||
        data.baseRevisionId !==
          (agent.id === A
            ? state.instructionRevision
            : state.createdAgentInstructions.get(agent.id)?.revision)
      )
        return send(409, { error: "instruction conflict" });
      const revision = randomUUID();
      if (agent.id === A) {
        state.instructions = data.content;
        state.instructionRevision = revision;
      } else
        state.createdAgentInstructions.set(agent.id, {
          content: data.content,
          revision,
        });
      result = {
        path: "AGENTS.md",
        content: data.content,
        revision: { id: revision },
      };
    } else if (agent && req.method === "PATCH") {
      Object.assign(agent, data);
      result = agent;
    } else if (path === `/api/companies/${W}/issues` && req.method === "POST") {
      result = {
        id: randomUUID(),
        companyId: W,
        identifier: `PAP-${state.issues.length + 1}`,
        createdAt: stamp,
        updatedAt: stamp,
        ...data,
      };
      state.issues.unshift(result);
    } else if (issue && path.endsWith("/comments") && req.method === "POST") {
      result = {
        id: randomUUID(),
        companyId: W,
        issueId: issue.id,
        body: data.body,
        authorType: "user",
        authorUserId: U,
        createdAt: stamp,
      };
      state.comments.push(result);
      if (issue.assigneeAgentId || data.body.includes("@" + A))
        state.executions++;
    } else if (issue && req.method === "PATCH") {
      Object.assign(issue, data);
      result = issue;
      if (issue.assigneeAgentId && issue.status !== "backlog")
        state.executions++;
    } else return send(404, { error: "not found" });
    state.writes.push({ path, method: req.method, data });
    if (["lost", "cancelled"].includes(state.fault)) return res.destroy();
    if (state.fault === "5xx")
      return send(503, { error: "committed then unavailable" });
    if (state.fault === "malformed") {
      res.writeHead(200);
      return res.end("{invalid");
    }
    if (state.fault === "wrong-shape") return send(200, { ok: true });
    return send(200, result);
  });
  return { server, state };
}
