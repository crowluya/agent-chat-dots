// Use Orca's MIT-licensed Node client on every platform, including headless hosts.
const WebSocket = require("ws");
const {
  NODE_PAIRED_E2EE_PRIMITIVES,
  createPairedE2EEClientHandshake,
  readSealedFrame,
  acceptSealedReady,
  openSealedText,
  REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES,
} = require("./vendor/orca-client.cjs");

const capabilities = [
  "agent-session.structured.v1",
  "agent-session.structured.claude.v1",
  "agent-session.structured.pi-dialogs.v1",
  "agent-session.structured.registered-agents.v1",
  "agent-session.accepted-send.v1",
  "agent-session.queued-image-cards.v1",
];
let connection;
const active = new Map();
const publish = (message) => {
  if (process.connected) process.send(message);
};

function open({ id, method, params, runtimeId, timeout, stream }) {
  if (!connection || active.size >= 96) {
    publish({ id, type: "error" });
    return;
  }
  const handshake = createPairedE2EEClientHandshake({
    primitives: NODE_PAIRED_E2EE_PRIMITIVES,
    hostPublicKeyB64: connection.publicKeyB64,
    framing: "v2",
    transport: "direct",
    v2TokenCapabilities: true,
  });
  const socket = new WebSocket(connection.endpoint, {
    maxPayload: REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES,
    followRedirects: false,
    perMessageDeflate: false,
  });
  let phase = "ready";
  let sent = false;
  const deadline = setTimeout(fail, timeout);
  function close() {
    clearTimeout(deadline);
    active.delete(id);
    socket.terminate();
  }
  function fail() {
    if (!active.has(id)) return;
    close();
    publish({ id, type: "error", sent });
  }
  function send(requestId, method, params) {
    socket.send(
      handshake.channel.sealText(
        JSON.stringify({
          id: requestId,
          method,
          params,
          deviceToken: connection.deviceToken,
        }),
      ),
    );
  }
  active.set(id, close);
  socket.once("open", () => {
    try {
      socket.send(handshake.helloText());
    } catch {
      fail();
    }
  });
  socket.once("error", fail);
  socket.once("close", fail);
  socket.on("message", async (data, binary) => {
    try {
      const frame = readSealedFrame(data, binary);
      if (phase === "ready") {
        if (acceptSealedReady(handshake, frame) !== "accepted") return fail();
        phase = "auth";
        const auth = await handshake.sealAuth(
          { kind: "token", deviceToken: connection.deviceToken },
          { clientCapabilities: capabilities },
        );
        if (active.has(id)) socket.send(auth);
        return;
      }
      const opened = openSealedText(handshake, frame);
      if (opened.kind !== "text") return fail();
      if (phase === "auth") {
        if (handshake.classifyAuthReply(opened.text).kind !== "authenticated")
          return fail();
        phase = "status";
        send(id + "-status", "status.get");
        return;
      }
      const reply = JSON.parse(opened.text);
      if ("_keepalive" in reply) return;
      if (phase === "status") {
        if (
          reply.id !== id + "-status" ||
          reply.ok !== true ||
          reply.result?.runtimeProtocolVersion !== 3 ||
          reply._meta?.runtimeId !== runtimeId
        )
          return fail();
        phase = "rpc";
        sent = true;
        send(id, method, params);
        return;
      }
      if (reply.id !== id || reply._meta?.runtimeId !== runtimeId)
        return fail();
      if (!stream || reply.ok !== true) close();
      else clearTimeout(deadline);
      publish({
        id,
        type: "frame",
        ok: reply.ok === true,
        result: reply.result,
        code:
          reply.error?.data?.botFailure?.code === "groupChangedBeforeSend"
            ? "groupChangedBeforeSend"
            : reply.error?.code,
      });
    } catch {
      fail();
    }
  });
}

process.on("message", (message) => {
  if (message.type === "init" && !connection) {
    connection = message.connection;
  } else if (message.type === "open") {
    try {
      open(message);
    } catch {
      publish({ id: message.id, type: "error" });
    }
  } else if (message.type === "close") {
    active.get(message.id)?.();
  }
});
process.on("disconnect", () => {
  for (const close of active.values()) close();
  process.exit(0);
});
