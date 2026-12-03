import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as createTCPServer } from "node:net";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { createGateway } from "../server/gateway.mjs";
import { vncTarget, VncProxy } from "../server/vnc.mjs";

const W = "11111111-1111-4111-8111-111111111111",
  C = "22222222-2222-4222-8222-222222222222",
  A = "33333333-3333-4333-8333-333333333333",
  R = "44444444-4444-4444-8444-444444444444",
  G = "66666666-6666-4666-8666-666666666666";
const listen = async (server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
};
const stop = (server) =>
  new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections?.();
  });
async function fixture(t, banner = "RFB 003.008\n") {
  const dir = await mkdtemp(path.join(tmpdir(), "acs-vnc-"));
  const nativeSockets = new Set(),
    received = [];
  let connections = 0,
    denied = false,
    runtime = R,
    chatOwner = "owner";
  let chatReads = 0;
  let group = { id: G, agent_ids: [A], status: "active" };
  const saveGroup = () =>
    writeFile(
      path.join(dir, "groups.json"),
      JSON.stringify({
        schema: 1,
        scopes: { [JSON.stringify(["vnc-test", "owner", W])]: [group] },
      }),
    );
  await saveGroup();
  const native = createTCPServer((socket) => {
    nativeSockets.add(socket);
    connections++;
    socket.on("error", () => {});
    socket.on("close", () => nativeSockets.delete(socket));
    if (banner) socket.write(banner);
    socket.on("data", (data) => {
      received.push(data);
      native.emit("client-data", data);
      socket.write(data);
    });
  });
  await listen(native);
  const upstream = createServer(async (req, res) => {
    const p = new URL(req.url, "http://fixture").pathname;
    for await (const _ of req) {
    }
    const send = (value, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (p === "/api/config") return send({ server_version: "v0.4.29" });
    if (p === "/api/me")
      return send({
        id:
          req.headers.authorization === "Bearer mul_other" ? "other" : "owner",
      });
    if (p === "/api/workspaces") return send([{ id: W }]);
    if (denied) return send({ error: "revoked" }, 403);
    if (p === `/api/chat/sessions/${C}`) {
      chatReads++;
      return send({
        id: C,
        workspace_id: W,
        creator_id: chatOwner,
        agent_id: A,
      });
    }
    if (p === `/api/agents/${A}`) return send({ id: A, runtime_id: runtime });
    return send({ error: "fixture missing" }, 404);
  });
  const gateway = createGateway({
    connectionId: "vnc-test",
    upstream: await listen(upstream),
    storePath: path.join(dir, "groups.json"),
  });
  const base = await listen(gateway);
  const login = async (token = "mul_owner") => {
    const r = await fetch(base + "/app/login/pat", {
      method: "POST",
      headers: { "X-Agent-Chat": "1" },
      body: JSON.stringify({ token }),
    });
    assert.equal(r.status, 200);
    return r.headers.get("set-cookie").split(";")[0];
  };
  const cookie = await login();
  const issue = async ({
    auth = cookie,
    workspace = W,
    origin,
    port = native.address().port,
    host = "127.0.0.1",
    chat = C,
    fields = {},
  } = {}) => {
    const r = await fetch(base + "/app/vnc/sessions", {
      method: "POST",
      headers: {
        "X-Agent-Chat": "1",
        "X-Workspace-ID": workspace,
        ...(auth ? { Cookie: auth } : {}),
        ...(origin ? { Origin: origin } : {}),
      },
      body: JSON.stringify({ host, port, chat_session_id: chat, ...fields }),
    });
    return { status: r.status, data: await r.json() };
  };
  const socket = (grant, auth = cookie, origin = base) =>
    new WebSocket(base.replace("http:", "ws:") + grant.path, {
      headers: { Cookie: auth, Origin: origin },
    });
  const rejected = async (grant, auth = cookie, origin = base) =>
    new Promise((resolve, reject) => {
      const ws = socket(grant, auth, origin);
      ws.on("error", () => {});
      ws.once("open", () => {
        ws.terminate();
        reject(Error("Unauthorized websocket opened"));
      });
      ws.once("unexpected-response", (_req, res) => {
        res.resume();
        ws.terminate();
        resolve(res.statusCode);
      });
    });
  t.after(async () => {
    await stop(gateway);
    await gateway.gatewayClosed;
    for (const socket of nativeSockets) socket.destroy();
    await stop(native);
    await stop(upstream);
    await rm(dir, { recursive: true, force: true });
  });
  return {
    issue,
    socket,
    rejected,
    login,
    base,
    cookie,
    native,
    received,
    get connections() {
      return connections;
    },
    get chatReads() {
      return chatReads;
    },
    setGroup: async (patch) => {
      group = { ...group, ...patch };
      await saveGroup();
    },
    deny: () => (denied = true),
    rebind: () => (runtime = A),
    otherChat: () => (chatOwner = "other"),
  };
}
test("group VNC reaches the selected member runtime without creating or reading a private chat", async (t) => {
  const f = await fixture(t);
  const grant = await f.issue({
    fields: { chat_session_id: undefined, group_id: G, agent_id: A },
  });
  assert.equal(grant.status, 201);
  assert.equal(grant.data.runtime_id, R);
  const ws = f.socket(grant.data);
  ws.on("error", () => {});
  assert.equal((await once(ws, "message"))[0].toString(), "RFB 003.008\n");
  assert.equal(f.chatReads, 0);
  assert.equal(f.connections, 1);
  ws.terminate();
});
test("group VNC rejects foreign owners, workspaces, nonmembers, archived groups and ambiguous scope", async (t) => {
  const f = await fixture(t);
  const fields = { chat_session_id: undefined, group_id: G, agent_id: A };
  assert.equal(
    (await f.issue({ auth: await f.login("mul_other"), fields })).status,
    404,
  );
  assert.equal((await f.issue({ workspace: A, fields })).status, 403);
  assert.equal(
    (await f.issue({ fields: { ...fields, agent_id: C } })).status,
    403,
  );
  assert.equal(
    (await f.issue({ fields: { ...fields, agent_id: undefined } })).status,
    400,
  );
  assert.equal(
    (await f.issue({ fields: { ...fields, chat_session_id: C } })).status,
    400,
  );
  await f.setGroup({ status: "archived" });
  assert.equal((await f.issue({ fields })).status, 403);
  assert.equal(f.connections, 0);
});
test("group VNC grants are revalidated after member removal, runtime rebinding and revoked native access", async (t) => {
  const f = await fixture(t);
  const fields = { chat_session_id: undefined, group_id: G, agent_id: A };
  const first = (await f.issue({ fields })).data;
  await f.setGroup({ agent_ids: [] });
  assert.equal(await f.rejected(first), 403);
  await f.setGroup({ agent_ids: [A] });
  const second = (await f.issue({ fields })).data;
  f.rebind();
  assert.equal(await f.rejected(second), 409);
  const third = (await f.issue({ fields })).data;
  f.deny();
  assert.equal(await f.rejected(third), 403);
  assert.equal(f.connections, 0);
});
test("VNC accepts explicit IP/port, rejects hostnames, URLs and metadata/multicast destinations", () => {
  assert.deepEqual(vncTarget({ host: " 100.64.0.1 ", port: "5900" }), {
    host: "100.64.0.1",
    port: 5900,
  });
  assert.deepEqual(vncTarget({ host: "[::1]", port: 5901 }), {
    host: "::1",
    port: 5901,
  });
  for (const host of [
    "google.com",
    "http://127.0.0.1",
    "0.0.0.0",
    "169.254.169.254",
    "224.0.0.1",
    "::",
    "fe80::1",
    "ff02::1",
    "::ffff:169.254.169.254",
  ])
    assert.throws(() => vncTarget({ host, port: 5900 }), { status: 400 }, host);
  for (const port of [0, 65536, 5900.5, true, null])
    assert.throws(() => vncTarget({ host: "127.0.0.1", port }), {
      status: 400,
    });
});
test("VNC grant requires login, same-origin write, workspace and private chat access before dialing", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.issue({ auth: null })).status, 401);
  assert.equal(
    (await f.issue({ origin: "https://foreign.invalid" })).status,
    403,
  );
  assert.equal((await f.issue({ workspace: A })).status, 403);
  assert.equal((await f.issue({ chat: "not-a-private-chat" })).status, 400);
  f.otherChat();
  assert.equal((await f.issue()).status, 403);
  f.deny();
  assert.equal((await f.issue()).status, 403);
  assert.equal(f.connections, 0);
});
test("VNC binary tunnel verifies RFB, carries native bytes and closes on application logout", async (t) => {
  const f = await fixture(t),
    grant = await f.issue();
  assert.equal(grant.status, 201);
  assert.equal(grant.data.runtime_id, R);
  const ws = f.socket(grant.data),
    greeting = once(ws, "message");
  ws.on("error", () => {});
  const [data, binary] = await greeting;
  assert.equal(data.toString(), "RFB 003.008\n");
  assert.equal(binary, true);
  const echoed = once(ws, "message"),
    nativeRead = once(f.native, "client-data");
  ws.send(Buffer.from("RFB 003.008\n"));
  assert.equal((await nativeRead)[0].toString(), "RFB 003.008\n");
  assert.equal((await echoed)[0].toString(), "RFB 003.008\n");
  const closed = once(ws, "close");
  assert.equal(
    (
      await fetch(f.base + "/app/session", {
        method: "DELETE",
        headers: { Cookie: f.cookie, "X-Agent-Chat": "1" },
      })
    ).status,
    200,
  );
  await closed;
  assert.equal(f.connections, 1);
});
test("VNC tickets are single-use, bound to one login and reject foreign WebSocket origins", async (t) => {
  const f = await fixture(t),
    grant = (await f.issue()).data;
  const other = await f.login("mul_other");
  assert.equal(await f.rejected(grant, other), 403);
  assert.equal(
    await f.rejected(grant, f.cookie, "https://foreign.invalid"),
    403,
  );
  const ws = f.socket(grant);
  ws.on("error", () => {});
  await once(ws, "message");
  assert.equal(await f.rejected(grant), 403);
  ws.terminate();
  assert.equal(f.connections, 1);
});
test("VNC grant is invalidated when runtime binding changes or native permission is revoked", async (t) => {
  const f = await fixture(t),
    grant = (await f.issue()).data;
  f.rebind();
  assert.equal(await f.rejected(grant), 409);
  const second = (await f.issue()).data;
  f.deny();
  assert.equal(await f.rejected(second), 403);
  assert.equal(f.connections, 0);
});
test("VNC never forwards browser bytes to a non-RFB service", async (t) => {
  const f = await fixture(t, "SSH-2.0-not-a-VNC-service\r\n"),
    grant = (await f.issue()).data;
  const ws = f.socket(grant),
    messages = [];
  ws.on("error", () => {});
  ws.on("open", () =>
    ws.send(Buffer.from("GET /must-not-reach-native-service HTTP/1.1\r\n\r\n")),
  );
  ws.on("message", (d) => messages.push(d));
  await once(ws, "close");
  assert.equal(messages.length, 0);
  assert.equal(f.received.length, 0);
});
test("concurrent VNC grant creation cannot exceed the per-login budget", async (t) => {
  const f = await fixture(t);
  const grants = await Promise.all(Array.from({ length: 12 }, () => f.issue()));
  assert.equal(grants.filter((r) => r.status === 201).length, 4);
  assert.equal(grants.filter((r) => r.status === 429).length, 8);
  assert.equal(f.connections, 0);
});
test("active VNC bridges close after native permission revocation or runtime rebinding", async () => {
  for (const change of ["permission", "runtime"]) {
    const session = { id: "s", connections: new Set() },
      cookie = "test=s",
      sockets = new Set();
    let permitted = true,
      runtime = R,
      checks = 0;
    const proxy = new VncProxy({
      lookup: (req) => (req.headers.cookie === cookie ? session : null),
      timeout: 1000,
      checkInterval: 25,
      authorize: async () => {
        checks++;
        if (!permitted) throw Object.assign(Error("revoked"), { status: 403 });
        return { chat: C, agent: A, runtime };
      },
    });
    const native = createTCPServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => sockets.delete(socket));
      socket.write("RFB 003.008\n");
    });
    await listen(native);
    const server = createServer();
    server.on(
      "upgrade",
      (req, socket, head) => void proxy.upgrade(req, socket, head, server),
    );
    const base = await listen(server);
    let ws;
    try {
      const grant = await proxy.issue({ headers: { cookie } }, session, W, {
        host: "127.0.0.1",
        port: native.address().port,
        chat_session_id: C,
      });
      ws = new WebSocket(base.replace("http:", "ws:") + grant.path, {
        headers: { Cookie: cookie, Origin: base },
      });
      ws.on("error", () => {});
      await once(ws, "message");
      if (change === "permission") permitted = false;
      else runtime = A;
      await once(ws, "close");
      assert(
        checks >= 3,
        "Source authorization is rechecked after the stream is established",
      );
      assert.equal(proxy.connections.size, 0);
      assert.equal(session.connections.size, 0);
    } finally {
      ws?.terminate();
      proxy.close();
      for (const socket of sockets) socket.destroy();
      await stop(server);
      await stop(native);
    }
  }
});
test("expired VNC tickets and stalled greetings release all connection resources", async (t) => {
  const session = { id: "s", connections: new Set() },
    cookie = "test=s";
  const vnc = new VncProxy({
    lookup: (req) => (req.headers.cookie === cookie ? session : null),
    authorize: async () => ({ chat: C, agent: A, runtime: R }),
    ticketTTL: 10,
    timeout: 30,
    checkInterval: 20,
  });
  const tcp = createTCPServer((socket) => {
    socket.on("error", () => {});
    socket.on("close", () => tcp.emit("client-closed"));
  });
  await listen(tcp);
  const http = createServer();
  http.on(
    "upgrade",
    (req, socket, head) => void vnc.upgrade(req, socket, head, http),
  );
  const base = await listen(http);
  t.after(async () => {
    vnc.close();
    await stop(http);
    await stop(tcp);
  });
  const req = { headers: { cookie } },
    data = { host: "127.0.0.1", port: tcp.address().port, chat_session_id: C };
  const grant = await vnc.issue(req, session, W, data);
  for (const ticket of vnc.tickets.values()) ticket.expires = Date.now() - 1;
  vnc.prune();
  assert.equal(vnc.tickets.size, 0);
  const fresh = await vnc.issue(req, session, W, data);
  const ws = new WebSocket(base.replace("http:", "ws:") + fresh.path, {
    headers: { Cookie: cookie, Origin: base },
  });
  ws.on("error", () => {});
  const nativeClosed = once(tcp, "client-closed");
  await once(ws, "close");
  await nativeClosed;
  assert.equal(session.connections.size, 0);
  assert.equal(vnc.connections.size, 0);
  assert(grant.path !== fresh.path);
});

async function congestedBridge(t, options = {}) {
  const { clientOptions, protocols = [], scope, ...proxyOptions } = options;
  const session = { id: "slow-viewer", connections: new Set() },
    sockets = new Set(),
    records = [],
    payload = Buffer.alloc(16 * 1024 * 1024, 19);
  let bridge,
    received = 0,
    corrupted = false,
    checks = 0;
  const proxy = new VncProxy({
    lookup: () => session,
    authorize: async () => {
      checks++;
      return { agent: A, runtime: R };
    },
    checkInterval: 30,
    heartbeatTimeout: 90,
    sendTimeout: 2000,
    log: (record) => records.push(record),
    ...proxyOptions,
  });
  const native = createTCPServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    socket.write("RFB 003.008\n");
    socket.once("data", () => socket.write(payload));
  });
  await listen(native);
  const server = createServer();
  server.on("upgrade", (req, socket, head) =>
    proxy.wss.handleUpgrade(req, socket, head, (ws) => {
      bridge = ws;
      proxy.bridge(
        ws,
        {
          host: "127.0.0.1",
          port: native.address().port,
          cookie: "test=slow",
          agent: A,
          runtime: R,
          scope,
        },
        session,
        server,
      );
    }),
  );
  const base = await listen(server);
  const client = new WebSocket(
    base.replace("http:", "ws:"),
    protocols,
    clientOptions,
  );
  client.on("error", () => {});
  await once(client, "message");
  client.on("message", (data, binary) => {
    if (!binary) return;
    received += data.length;
    if (data.some((byte) => byte !== 19)) corrupted = true;
    if (received === payload.length) client.emit("payload-complete");
  });
  t.after(async () => {
    client.terminate();
    proxy.close();
    for (const socket of sockets) socket.destroy();
    await stop(server);
    await stop(native);
  });
  return {
    client,
    proxy,
    records,
    session,
    get bridge() {
      return bridge;
    },
    get received() {
      return received;
    },
    get corrupted() {
      return corrupted;
    },
    get checks() {
      return checks;
    },
  };
}

test(
  "active group VNC rechecks its original group scope and closes after member access is revoked",
  { timeout: 3000 },
  async (t) => {
    let permitted = true;
    const seen = [];
    const scope = { group_id: G, agent_id: A };
    const f = await congestedBridge(t, {
      scope,
      authorize: async (_session, _workspace, _chat, _signal, currentScope) => {
        seen.push(currentScope);
        if (!permitted) throw Error("Group member removed");
        return { agent: A, runtime: R };
      },
    });
    permitted = false;
    await once(f.client, "close");
    assert.deepEqual(seen, [scope]);
    assert.equal(f.records.at(-1).reason, "authorization_failed");
    assert.equal(f.proxy.connections.size, 0);
  },
);

test(
  "opt-in VNC latency measures delayed pong RTT without changing native screen bytes",
  { timeout: 5000 },
  async (t) => {
    const f = await congestedBridge(t, {
      protocols: "acs-vnc-latency",
      clientOptions: { autoPong: false },
      heartbeatTimeout: 1000,
    });
    const timers = new Set();
    t.after(() => {
      for (const timer of timers) clearTimeout(timer);
    });
    const respond = () => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (f.client.readyState === WebSocket.OPEN) f.client.pong();
      }, 120);
      timers.add(timer);
    };
    f.client.on("ping", respond);
    // The initial probe can arrive in the same packet as the RFB greeting,
    // before this test resumes from the helper's greeting promise.
    respond();
    const sample = new Promise((resolve) => {
      f.client.on("message", (data, binary) => {
        if (!binary) resolve(JSON.parse(data.toString()));
      });
    });
    const complete = once(f.client, "payload-complete");
    f.client.send(Buffer.from("request-frame"));
    const [measurement] = await Promise.all([sample, complete]);
    assert.equal(measurement.type, "vnc-latency");
    assert(
      measurement.rttMs >= 100,
      "RTT includes the actual delayed response",
    );
    assert(measurement.rttMs < 1000);
    assert.equal(f.received, 16 * 1024 * 1024);
    assert.equal(f.corrupted, false);
    assert.equal(f.client.protocol, "acs-vnc-latency");
    assert.equal(f.bridge.readyState, WebSocket.OPEN);
  },
);

test(
  "slow VNC viewer survives queued heartbeats, preserves screen bytes and keeps authorization checks",
  { timeout: 5000 },
  async (t) => {
    const f = await congestedBridge(t);
    f.client._socket.pause();
    f.client.send(Buffer.from("request-frame"));
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(f.bridge.readyState, WebSocket.OPEN);
    assert(f.bridge.bufferedAmount > 0, "Exercise actual socket backpressure");
    assert(f.checks >= 3, "Slow rendering must not suspend permission checks");
    const complete = once(f.client, "payload-complete");
    f.client._socket.resume();
    await complete;
    assert.equal(f.received, 16 * 1024 * 1024);
    assert.equal(f.corrupted, false);
    assert.equal(f.bridge.readyState, WebSocket.OPEN);
  },
);

test(
  "permanently stalled VNC viewer is bounded and records its close reason",
  { timeout: 5000 },
  async (t) => {
    const f = await congestedBridge(t, { sendTimeout: 180 });
    f.client._socket.pause();
    f.client.send(Buffer.from("request-frame"));
    await once(f.bridge, "close");
    assert.equal(f.records.at(-1).reason, "viewer_send_timeout");
    assert(f.records.at(-1).upstreamBytesReceived > 12);
    assert.equal(f.proxy.connections.size, 0);
    assert.equal(f.session.connections.size, 0);
  },
);

test(
  "VNC viewer that receives pings but never responds is disconnected",
  { timeout: 5000 },
  async (t) => {
    const f = await congestedBridge(t, { clientOptions: { autoPong: false } });
    await once(f.bridge, "close");
    assert.equal(f.records.at(-1).reason, "viewer_pong_timeout");
    assert.equal(f.proxy.connections.size, 0);
    assert.equal(f.session.connections.size, 0);
  },
);

test(
  "VNC tolerates delayed pongs behind a relay buffer even when its own queue is empty",
  { timeout: 5000 },
  async (t) => {
    const f = await congestedBridge(t, {
      clientOptions: { autoPong: false },
      heartbeatTimeout: 500,
    });
    const timers = new Set();
    t.after(() => {
      for (const timer of timers) clearTimeout(timer);
    });
    f.client.on("ping", () => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (f.client.readyState === WebSocket.OPEN) f.client.pong();
      }, 220);
      timers.add(timer);
    });
    assert.equal(f.bridge.bufferedAmount, 0);
    await once(f.bridge, "pong");
    assert.equal(f.bridge.readyState, WebSocket.OPEN);
    assert(f.checks >= 3);
  },
);
