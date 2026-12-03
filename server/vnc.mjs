import { BlockList, createConnection, isIP } from "node:net";
import { randomBytes } from "node:crypto";
import { createWebSocketStream, WebSocketServer } from "ws";

const denied = new BlockList();
for (const [ip, bits] of [
  ["0.0.0.0", 8],
  ["169.254.0.0", 16],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
])
  denied.addSubnet(ip, bits, "ipv4");
denied.addAddress("::", "ipv6");
denied.addSubnet("fe80::", 10, "ipv6");
denied.addSubnet("ff00::", 8, "ipv6");
const fail = (message, status = 400) =>
  Object.assign(Error(message), { status });
export function vncTarget(data) {
  if (!data || typeof data !== "object") throw fail("请输入 VNC 地址");
  const host = String(data.host || "")
    .trim()
    .replace(/^\[([^\]]+)\]$/, "$1");
  const family = isIP(host);
  if (!family || denied.check(host, family === 4 ? "ipv4" : "ipv6"))
    throw fail("请输入可连接的 IPv4 或 IPv6 地址");
  const port = Number(data.port);
  if (
    !["number", "string"].includes(typeof data.port) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw fail("VNC 端口应为 1–65535 的整数");
  return { host, port };
}

// An authenticated, single-use, short-lived grant precedes every TCP bridge.
// A target must identify itself with an RFB banner before any client bytes pass.
export class VncProxy {
  constructor({
    lookup,
    authorize,
    timeout = 8000,
    ticketTTL = 30000,
    checkInterval = 30000,
    heartbeatTimeout = 120000,
    sendTimeout = 120000,
    log = (record) => console.info(JSON.stringify(record)),
  }) {
    Object.assign(this, {
      lookup,
      authorize,
      timeout,
      ticketTTL,
      checkInterval,
      heartbeatTimeout,
      sendTimeout,
      log,
    });
    this.tickets = new Map();
    this.connections = new Set();
    this.wss = new WebSocketServer({
      noServer: true,
      perMessageDeflate: false,
      maxPayload: 4 * 1024 * 1024,
    });
  }
  prune() {
    for (const [key, value] of this.tickets)
      if (
        value.expires <= Date.now() ||
        !this.lookup({ headers: { cookie: value.cookie } })
      )
        this.tickets.delete(key);
  }
  async issue(req, session, workspace, data) {
    this.prune();
    const target = vncTarget(data);
    const scope =
      data.group_id !== undefined || data.agent_id !== undefined
        ? { group_id: data.group_id, agent_id: data.agent_id }
        : undefined;
    if (
      this.tickets.size >= 512 ||
      [...this.tickets.values()].filter((t) => t.session === session.id)
        .length +
        [...this.connections].filter((c) => c.session === session.id).length >=
        4
    )
      throw fail("远程桌面连接过多，请先关闭已有连接", 429);
    const binding = await this.authorize(
      session,
      workspace,
      data.chat_session_id,
      undefined,
      scope,
    );
    if (this.lookup(req)?.id !== session.id) throw fail("登录已失效", 401);
    if (
      this.tickets.size >= 512 ||
      [...this.tickets.values()].filter((t) => t.session === session.id)
        .length +
        [...this.connections].filter((c) => c.session === session.id).length >=
        4
    )
      throw fail("远程桌面连接过多，请先关闭已有连接", 429);
    const id = randomBytes(32).toString("hex");
    this.tickets.set(id, {
      ...target,
      ...binding,
      scope,
      workspace,
      session: session.id,
      cookie: req.headers.cookie,
      expires: Date.now() + this.ticketTTL,
    });
    return {
      path: `/app/vnc/stream/${id}`,
      expires_in: this.ticketTTL / 1000,
      runtime_id: binding.runtime,
    };
  }
  async upgrade(req, socket, head, listener) {
    socket.on("error", () => {});
    let timer, cancel;
    try {
      const url = new URL(req.url, "http://vnc.local");
      if (
        !/^\/app\/vnc\/stream\/[a-f0-9]{64}$/.test(url.pathname) ||
        url.search
      )
        throw fail("连接不存在", 404);
      const origin = new URL(req.headers.origin || "invalid:");
      if (
        !["http:", "https:"].includes(origin.protocol) ||
        origin.host !== req.headers.host
      )
        throw fail("请从当前应用连接远程桌面", 403);
      this.prune();
      const session = this.lookup(req);
      if (!session) throw fail("请先登录", 401);
      const id = url.pathname.split("/").at(-1),
        grant = this.tickets.get(id);
      if (!grant || grant.session !== session.id)
        throw fail("连接已过期或不属于当前登录", 403);
      this.tickets.delete(id);
      const controller = new AbortController();
      cancel = () => controller.abort();
      socket.once("close", cancel);
      timer = setTimeout(() => {
        controller.abort();
        socket.destroy();
      }, this.timeout);
      const current = await this.authorize(
        session,
        grant.workspace,
        grant.chat,
        controller.signal,
        grant.scope,
      );
      if (current.agent !== grant.agent || current.runtime !== grant.runtime)
        throw fail("智能体运行时已变化，请重新连接", 409);
      if (socket.destroyed || controller.signal.aborted) return;
      if (this.lookup(req)?.id !== session.id) throw fail("登录已失效", 401);
      if (
        [...this.connections].filter((c) => c.session === session.id).length >=
        4
      )
        throw fail("连接过多", 429);
      clearTimeout(timer);
      socket.removeListener("close", cancel);
      this.wss.handleUpgrade(req, socket, head, (ws) =>
        this.bridge(ws, grant, session, listener),
      );
    } catch (error) {
      if (!socket.destroyed)
        socket.end(
          `HTTP/1.1 ${[400, 401, 403, 404, 409, 429].includes(error.status) ? error.status : 502} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
        );
    } finally {
      clearTimeout(timer);
      if (cancel) socket.removeListener("close", cancel);
    }
  }
  bridge(ws, grant, session, listener) {
    const tcp = createConnection({ host: grant.host, port: grant.port });
    tcp.setNoDelay(true);
    tcp.setKeepAlive(true, 30000);
    let stream,
      verified = false,
      closed = false,
      checking = false,
      pingPending = false,
      pingSentAt = 0,
      pingQueuedAt = 0,
      pingSequence = 0;
    const startedAt = Date.now();
    const connectionId = randomBytes(6).toString("hex");
    const reportsLatency = ws.protocol === "acs-vnc-latency";
    const connection = {
      session: session.id,
      listener,
      close: () => close("session_closed"),
    };
    const close = (reason = "connection_closed") => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      clearInterval(heartbeat);
      clearInterval(latencyHeartbeat);
      this.log({
        event: "vnc_closed",
        at: new Date().toISOString(),
        connection: connectionId,
        reason,
        durationMs: Date.now() - startedAt,
        upstreamBytesReceived: tcp.bytesRead,
        upstreamBytesSent: tcp.bytesWritten,
        downstreamQueuedBytes: ws.bufferedAmount,
      });
      tcp.destroy();
      stream?.destroy();
      ws.terminate();
      session.connections.delete(close);
      this.connections.delete(connection);
    };
    this.connections.add(connection);
    session.connections.add(close);
    const timer = setTimeout(() => close("rfb_greeting_timeout"), this.timeout);
    const ping = () => {
      if (closed || pingPending || pingSentAt) return;
      const sequence = ++pingSequence;
      pingPending = true;
      pingQueuedAt = Date.now();
      ws.ping((error) => {
        if (closed || sequence !== pingSequence) return;
        if (error) return close("viewer_ping_error");
        pingPending = false;
        pingSentAt = Date.now();
      });
    };
    const heartbeat = setInterval(async () => {
      if (!this.lookup({ headers: { cookie: grant.cookie } }))
        return close("session_expired");
      const now = Date.now();
      // A ping queued behind screen data has not tested the viewer yet.
      // Keep authorization checks running while the transport drains.
      if (
        pingQueuedAt &&
        now - pingQueuedAt >= this.sendTimeout &&
        (pingPending || ws.bufferedAmount > 0)
      )
        return close("viewer_send_timeout");
      if (
        pingSentAt &&
        now - pingSentAt >= this.heartbeatTimeout &&
        ws.bufferedAmount === 0
      )
        return close("viewer_pong_timeout");
      ping();
      if (checking) return;
      checking = true;
      try {
        const binding = await this.authorize(
          session,
          grant.workspace,
          grant.chat,
          AbortSignal.timeout(this.timeout),
          grant.scope,
        );
        if (binding.agent !== grant.agent || binding.runtime !== grant.runtime)
          close("runtime_changed");
      } catch {
        close("authorization_failed");
      } finally {
        checking = false;
      }
    }, this.checkInterval);
    heartbeat.unref();
    // Opt-in viewers receive text telemetry alongside unchanged binary RFB.
    // Reuse the heartbeat so congestion never starts parallel probes or
    // shortens the weak-network response window.
    const latencyHeartbeat = reportsLatency
      ? setInterval(() => {
          if (verified) ping();
        }, 3000)
      : undefined;
    latencyHeartbeat?.unref();
    ws.on("pong", () => {
      const rttMs = pingQueuedAt
        ? Math.max(0, Date.now() - pingQueuedAt)
        : null;
      pingSequence++;
      pingPending = false;
      pingSentAt = 0;
      pingQueuedAt = 0;
      if (reportsLatency && verified && !closed && rttMs !== null)
        ws.send(JSON.stringify({ type: "vnc-latency", rttMs }), (error) => {
          if (error) close("viewer_telemetry_error");
        });
    });
    ws.on("error", () => close("viewer_socket_error"));
    ws.on("close", () => close("viewer_closed"));
    ws.on("message", (_data, binary) => {
      if (!verified || !binary) close("invalid_viewer_message");
    });
    tcp.on("error", () => close("upstream_socket_error"));
    tcp.on("close", () => close("upstream_closed"));
    let greeting = Buffer.alloc(0);
    const onGreeting = (data) => {
      greeting = Buffer.concat([greeting, data]);
      if (greeting.length < 12) return;
      if (
        !/^RFB 003\.\d{3}\n$/.test(greeting.subarray(0, 12).toString("ascii"))
      )
        return close("invalid_rfb_greeting");
      tcp.pause();
      tcp.off("data", onGreeting);
      clearTimeout(timer);
      verified = true;
      stream = createWebSocketStream(ws, { highWaterMark: 64 * 1024 });
      stream.on("error", () => close("stream_error"));
      stream.write(greeting);
      tcp.pipe(stream).pipe(tcp);
      if (reportsLatency) ping();
    };
    tcp.on("data", onGreeting);
  }
  closeListener(listener) {
    for (const connection of this.connections)
      if (connection.listener === listener) connection.close();
  }
  close() {
    for (const connection of this.connections) connection.close();
    this.tickets.clear();
    this.wss.close();
  }
}
