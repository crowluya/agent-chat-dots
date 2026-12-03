import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  paperclipTransport,
  PAPERCLIP_SOURCE_COMMIT,
} from "../server/providers/paperclip/transport.mjs";
import { listen, close } from "./helpers/management-fixture.mjs";
async function setup(t) {
  const state = {
    mode: "board_key",
    user: "board-user",
    companies: ["11111111-1111-4111-8111-111111111111"],
    calls: [],
    foreign: false,
    commit: PAPERCLIP_SOURCE_COMMIT,
    redirect: false,
  };
  const sink = createServer((req, res) => {
    state.leaked = true;
    res.end("{}");
  });
  const sinkURL = await listen(sink);
  const server = createServer((req, res) => {
    state.calls.push({
      path: req.url,
      method: req.method,
      auth: req.headers.authorization,
      cookie: req.headers.cookie,
      scope: req.headers["x-workspace-id"],
    });
    const send = (data) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (state.redirect) {
      res.writeHead(302, { Location: sinkURL });
      return res.end();
    }
    if (req.headers.authorization !== "Bearer fixture-board-key") {
      res.writeHead(401);
      return res.end("{}");
    }
    const url = new URL(req.url, "http://fixture");
    if (url.pathname === "/api/auth/get-session")
      return send({
        session: {
          id: `paperclip:${state.mode}:${state.user}`,
          userId: state.user,
        },
        user: {
          id: state.user,
          name: "Board user",
          email: "same@example.com",
          secret: "must-not-escape",
        },
      });
    if (url.pathname === "/api/companies")
      return send(
        state.companies.map((id) => ({ id, name: id, secret: "hidden" })),
      );
    if (url.pathname === "/api/health")
      return send({ commit: state.commit, version: "fixture-source" });
    const row = {
      id: "33333333-3333-4333-8333-333333333333",
      companyId: state.foreign
        ? "another-company"
        : "11111111-1111-4111-8111-111111111111",
      issueId: "33333333-3333-4333-8333-333333333333",
      name: "Native resource",
      title: "Native issue",
      status: "backlog",
      body: "Comment",
      createdAt: "2026-11-05T00:00:00Z",
    };
    if (url.pathname.endsWith("/comments"))
      return send([{ ...row, id: "comment-one" }]);
    if (
      [
        "/api/companies/11111111-1111-4111-8111-111111111111/agents",
        "/api/companies/11111111-1111-4111-8111-111111111111/projects",
        "/api/companies/11111111-1111-4111-8111-111111111111/issues",
      ].includes(url.pathname)
    )
      return send([row]);
    return send(row);
  });
  const upstream = await listen(server);
  t.after(async () => {
    await close(server);
    await close(sink);
  });
  const transport = paperclipTransport({ upstream });
  const session = await transport.authenticate(
    { token: "fixture-board-key" },
    "pat",
  );
  return { transport, session, state };
}
test("Paperclip Board key identity comes from upstream, not email or ambient local identity", async (t) => {
  const { transport, session, state } = await setup(t);
  assert.equal(session.user.id, "board-user");
  assert(!JSON.stringify(session.user).includes("secret"));
  for (const mode of ["local_implicit", "session", "agent_key"]) {
    state.mode = mode;
    await assert.rejects(
      transport.authenticate({ token: "fixture-board-key" }, "pat"),
      (e) => e.status === 401,
    );
  }
  state.mode = "board_key";
  state.user = "changed-user";
  await assert.rejects(transport.scopes(session), (e) => e.status === 401);
});
test("Paperclip reads authorize accessible company and each object, with no Multica headers", async (t) => {
  const { transport, session, state } = await setup(t);
  assert.deepEqual(
    (await transport.scopes(session)).map((s) => s.id),
    ["11111111-1111-4111-8111-111111111111"],
  );
  for (const method of ["agents", "projects", "issues"])
    assert.equal(
      (await transport[method](session, "11111111-1111-4111-8111-111111111111"))
        .length,
      1,
    );
  for (const method of ["agent", "project", "issue"])
    assert.equal(
      (
        await transport[method](
          session,
          "11111111-1111-4111-8111-111111111111",
          "33333333-3333-4333-8333-333333333333",
        )
      ).id,
      "33333333-3333-4333-8333-333333333333",
    );
  assert.equal(
    (
      await transport.comments(
        session,
        "11111111-1111-4111-8111-111111111111",
        "33333333-3333-4333-8333-333333333333",
      )
    )[0].body,
    "Comment",
  );
  const before = state.calls.length;
  await assert.rejects(
    transport.agents(session, "forbidden"),
    (e) => e.status === 403,
  );
  assert(
    !state.calls.slice(before).some((c) => c.path.includes("/forbidden/")),
  );
  state.foreign = true;
  await assert.rejects(
    transport.issue(
      session,
      "11111111-1111-4111-8111-111111111111",
      "33333333-3333-4333-8333-333333333333",
    ),
    (e) => e.status === 403,
  );
  await assert.rejects(
    transport.projects(session, "11111111-1111-4111-8111-111111111111"),
    (e) => e.code === "INVALID_RESPONSE",
  );
  assert(state.calls.every((c) => c.method === "GET" && !c.cookie && !c.scope));
  assert(
    state.calls.every(
      (c) => !c.path.includes("runtimes") && !c.path.includes("chat"),
    ),
  );
});
test("Paperclip source verification is explicit and never enables unaudited writes", async (t) => {
  const { transport, session, state } = await setup(t);
  assert.equal((await transport.verification(session)).sourceVerified, true);
  assert.equal((await transport.verification(session)).writesVerified, false);
  state.commit = null;
  assert.equal((await transport.verification(session)).sourceVerified, false);
  assert.equal(transport.write, undefined);
  assert.equal(transport.request, undefined);
});
test("Paperclip transport rejects redirect credentials, missing keys and unknown login/filter fields", async (t) => {
  const { transport, session, state } = await setup(t);
  await assert.rejects(
    transport.authenticate({ token: "", userId: "injected" }, "pat"),
  );
  await assert.rejects(
    transport.authenticate({ token: "fixture-board-key" }, "verify-code"),
    (e) => e.status === 422,
  );
  await assert.rejects(
    transport.issues(session, "11111111-1111-4111-8111-111111111111", {
      suppress_run: true,
    }),
  );
  state.redirect = true;
  await assert.rejects(
    transport.currentUser(session),
    (e) => e.code === "UPSTREAM_REDIRECT",
  );
  assert(!state.leaked);
  for (const upstream of [
    "http://user:password@localhost",
    "http://localhost?token=secret",
    "file:///private",
    "http://localhost/prefix",
  ])
    assert.throws(() => paperclipTransport({ upstream }));
});
