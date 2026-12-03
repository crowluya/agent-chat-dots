import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, readdir, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createGateway } from "../server/gateway.mjs";
import {
  MetricWriter,
  GenerationMetrics,
} from "../server/generation-metrics.mjs";
const U = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  W = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  T = "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  A = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const listen = async (s) => {
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${s.address().port}`;
};
const stop = async (s) => {
  s.closeAllConnections();
  await new Promise((r) => s.close(r));
};

test("gateway appends local metrics only after native task permission succeeds, including empty incremental pages", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "metrics-gateway-"));
  let allowed = true;
  const native = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/me")
      return res.end(
        JSON.stringify({
          id: req.headers.authorization === "Bearer mul_owner" ? U : A,
        }),
      );
    if (req.url.startsWith(`/api/tasks/${T}/messages`)) {
      if (!allowed) {
        res.statusCode = 403;
        return res.end(JSON.stringify({ error: "Forbidden" }));
      }
      return res.end(
        JSON.stringify(
          req.url.includes("since")
            ? []
            : [{ task_id: T, seq: 0, type: "text", content: "reply" }],
        ),
      );
    }
    res.statusCode = 404;
    res.end("{}");
  });
  const writer = new MetricWriter({
    root,
    context: { user: U, workspace: W, task: T, agent: A },
    provider: "codex",
  });
  await writer.record({
    step_id: "s",
    attempt_id: "a",
    output_tokens: 850,
    decode_ms: 10000,
  });
  const gateway = createGateway({
    upstream: await listen(native),
    storePath: path.join(root, "groups.json"),
    generationMetrics: new GenerationMetrics({
      root,
      owner: U,
      workspaces: [W],
    }),
  });
  const base = await listen(gateway);
  t.after(async () => {
    await stop(gateway);
    await stop(native);
    await rm(root, { recursive: true, force: true });
  });
  const endpoint = `/api/tasks/${T}/messages`;
  assert.equal((await fetch(base + endpoint)).status, 401);
  const login = async (token) =>
    (
      await fetch(base + "/app/login/pat", {
        method: "POST",
        headers: { "X-Agent-Chat": "1" },
        body: JSON.stringify({ token }),
      })
    ).headers
      .get("set-cookie")
      .split(";")[0];
  const cookie = await login("mul_owner");
  const headers = { Cookie: cookie, "X-Workspace-ID": W };
  const rows = await (await fetch(base + endpoint, { headers })).json();
  assert.equal(rows.length, 2);
  assert.equal(rows[1].input.output_tokens, 850);
  assert.equal(
    (await (await fetch(base + endpoint + "?since=0", { headers })).json())
      .length,
    1,
  );
  const otherCookie = await login("mul_other");
  assert.equal(
    (
      await (
        await fetch(base + endpoint, {
          headers: { ...headers, Cookie: otherCookie },
        })
      ).json()
    ).length,
    1,
  );
  allowed = false;
  const denied = await fetch(base + endpoint + "?since=0", { headers });
  assert.equal(denied.status, 403);
  assert(!JSON.stringify(await denied.json()).includes("850"));
});

test("metric SSE follows atomic files, rechecks permissions, snapshots on reconnect and closes on logout", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "metrics-events-"));
  let allowed = true,
    subscriptions = 0,
    releases = 0;
  const taskReads = [];
  const native = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/me")
      return res.end(
        JSON.stringify({
          id: req.headers.authorization === "Bearer mul_owner" ? U : A,
        }),
      );
    if (req.url === "/api/workspaces")
      return res.end(JSON.stringify([{ id: W, slug: "isolated" }]));
    if (req.url.startsWith(`/api/tasks/${T}/messages`)) {
      taskReads.push(req.url);
      if (!allowed) {
        res.statusCode = 403;
        return res.end('{"error":"Forbidden"}');
      }
      return res.end("[]");
    }
    res.statusCode = 403;
    res.end('{"error":"Forbidden"}');
  });
  const metrics = new GenerationMetrics({ root, owner: U, workspaces: [W] });
  const original = metrics.subscribe.bind(metrics);
  metrics.subscribe = async (...args) => {
    const unsubscribe = await original(...args);
    if (!unsubscribe) return null;
    subscriptions++;
    return () => {
      releases++;
      unsubscribe();
    };
  };
  const gateway = createGateway({
    upstream: await listen(native),
    storePath: path.join(root, "groups.json"),
    generationMetrics: metrics,
  });
  const base = await listen(gateway);
  const controllers = [];
  t.after(async () => {
    controllers.forEach((c) => c.abort());
    await stop(gateway);
    await stop(native);
    await rm(root, { recursive: true, force: true });
  });
  const login = async (token) =>
    (
      await fetch(base + "/app/login/pat", {
        method: "POST",
        headers: { "X-Agent-Chat": "1" },
        body: JSON.stringify({ token }),
      })
    ).headers
      .get("set-cookie")
      .split(";")[0];
  const cookie = await login("mul_owner");
  const url =
    base + `/app/generation-metrics/events?workspace_id=${W}&task_id=${T}`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal(
    (
      await fetch(url.replace(`workspace_id=${W}`, `workspace_id=${A}`), {
        headers: { Cookie: cookie },
      })
    ).status,
    403,
  );
  assert.equal(
    (await fetch(url + `&task_id=${A}`, { headers: { Cookie: cookie } }))
      .status,
    403,
  );
  assert.equal(
    (
      await fetch(url.replace(`task_id=${T}`, "task_id=../../escape"), {
        headers: { Cookie: cookie },
      })
    ).status,
    400,
  );
  const openStream = async (actor = cookie) => {
    const controller = new AbortController();
    controllers.push(controller);
    const response = await fetch(url, {
      headers: { Cookie: actor },
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    let buffer = "";
    return {
      controller,
      async next() {
        let timer;
        const read = async () => {
          for (;;) {
            const end = buffer.indexOf("\n\n");
            if (end >= 0) {
              const part = buffer.slice(0, end);
              buffer = buffer.slice(end + 2);
              if (part.startsWith("data: ")) return JSON.parse(part.slice(6));
              continue;
            }
            const { value, done } = await reader.read();
            if (done) return null;
            buffer += new TextDecoder().decode(value);
          }
        };
        try {
          return await Promise.race([
            read(),
            new Promise((_, reject) => {
              timer = setTimeout(() => {
                controller.abort();
                reject(Error("SSE frame timeout"));
              }, 5000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      },
    };
  };
  const stream = await openStream();
  assert.equal((await stream.next()).type, "metrics:ready");
  assert.deepEqual((await stream.next()).rows, []);
  const writer = new MetricWriter({
    root,
    context: { user: U, workspace: W, task: T, agent: A },
    provider: "dsh",
  });
  const sample = {
    step_id: "s",
    attempt_id: "a",
    output_tokens: 850,
    decode_ms: 10000,
  };
  await writer.record(sample);
  assert.equal((await stream.next()).rows[0].input.output_tokens, 850);
  const reads = taskReads.length;
  await writer.record({ ...sample, output_tokens: 1700 });
  assert.equal((await stream.next()).rows[0].input.output_tokens, 1700);
  assert(taskReads.length > reads);
  const directory = path.join(root, U, W, T);
  for (const file of await readdir(directory))
    await unlink(path.join(directory, file));
  assert.deepEqual((await stream.next()).rows, []);
  stream.controller.abort();
  await writer.record({ ...sample, output_tokens: 2550 });
  const restored = await openStream();
  assert.equal((await restored.next()).type, "metrics:ready");
  assert.equal((await restored.next()).rows[0].input.output_tokens, 2550);
  const other = await openStream(await login("mul_other"));
  assert.equal((await other.next()).type, "metrics:unsupported");
  assert.equal(await other.next(), null);
  allowed = false;
  await writer.record({ ...sample, output_tokens: 9999 });
  assert.deepEqual(await restored.next(), {
    type: "metrics:revoked",
    task_id: T,
  });
  assert.equal(await restored.next(), null);
  assert.equal((await fetch(url, { headers: { Cookie: cookie } })).status, 403);
  allowed = true;
  const loggedOut = await openStream();
  await loggedOut.next();
  await loggedOut.next();
  await fetch(base + "/app/session", {
    method: "DELETE",
    headers: { Cookie: cookie, "X-Agent-Chat": "1" },
  });
  assert.equal(await loggedOut.next(), null);
  assert.equal(releases, subscriptions);
  assert(
    taskReads.every((p) => p.endsWith(`since=${Number.MAX_SAFE_INTEGER}`)),
  );
});
