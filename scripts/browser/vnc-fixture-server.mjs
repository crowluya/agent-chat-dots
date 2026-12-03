// Local synthetic RFB server + real application gateway, for browser verification.
// Never contacts Multica, changes a runtime, or executes a real Agent.
import { createServer } from "node:http";
import { createServer as tcpServer } from "node:net";
import {
  createCipheriv,
  createDecipheriv,
  createDiffieHellman,
  getDiffieHellman,
  createHash,
  randomBytes,
} from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { WebSocketServer } from "ws";
import { createGateway } from "../../server/gateway.mjs";

const W = "11111111-1111-4111-8111-111111111111",
  C = "22222222-2222-4222-8222-222222222222",
  A = "33333333-3333-4333-8333-333333333333",
  R = "44444444-4444-4444-8444-444444444444",
  U = "55555555-5555-4555-8555-555555555555";
const stamp = new Date().toISOString();
const G = "77777777-7777-4777-8777-777777777777";
const agent = {
  id: A,
  name: "VNC 验证助手",
  description: "隔离桌面验证，不执行真实任务",
  runtime_id: R,
  status: "idle",
  model: "fixture",
};
const runtime = {
  id: R,
  name: "隔离 Linux 运行时",
  status: "online",
  provider: "local",
  device_info: "Synthetic RFB desktop",
};
const secondAgent = {
  ...agent,
  id: "66666666-6666-4666-8666-666666666666",
  name: "VNC 第二助手",
  runtime_id: "88888888-8888-4888-8888-888888888888",
};
const unboundAgent = {
  ...agent,
  id: "99999999-9999-4999-8999-999999999999",
  name: "未绑定电脑的成员",
  runtime_id: null,
};
const group = {
  id: G,
  title: "VNC 协作群",
  status: "active",
  agent_ids: [A, secondAgent.id, unboundAgent.id],
  captain_id: A,
  project_ids: [],
  lanes: {},
  created_at: stamp,
  updated_at: stamp,
};
const session = {
  id: C,
  workspace_id: W,
  creator_id: U,
  agent_id: A,
  title: "远程桌面协作",
  status: "active",
  created_at: stamp,
  updated_at: stamp,
  has_unread: false,
  unread_count: 0,
};
const messages = [
  {
    id: A,
    chat_session_id: C,
    role: "assistant",
    content:
      "远程桌面已准备好。打开右上角的电脑按钮，连接后可以一边讨论，一边查看运行时画面。",
    created_at: stamp,
  },
];
const state = {
  connections: 0,
  authenticated: 0,
  keyEvents: [],
  pointerEvents: [],
  sentMessages: [],
  active: 0,
  authMode: "vnc",
  ardAuthenticated: 0,
  resizeMode: "unsupported",
  resizeRequests: [],
  encodings: [],
  frames: [],
};
const nativeSockets = new Set();
const listen = async (server, port = 0) =>
  new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () => resolve(server.address().port)),
  );
const WIDTH = 960,
  HEIGHT = 600;
const pixels = Buffer.alloc(WIDTH * HEIGHT * 4);
function rectangle(x, y, w, h, r, g, b) {
  for (let j = y; j < Math.min(y + h, HEIGHT); j++)
    for (let i = x; i < Math.min(x + w, WIDTH); i++) {
      const at = (j * WIDTH + i) * 4;
      pixels[at] = r;
      pixels[at + 1] = g;
      pixels[at + 2] = b;
    }
}
rectangle(0, 0, WIDTH, HEIGHT, 20, 32, 53);
rectangle(0, 0, WIDTH, 34, 31, 48, 73);
rectangle(36, 70, 888, 470, 237, 243, 250);
rectangle(36, 70, 888, 42, 218, 229, 242);
rectangle(52, 83, 12, 12, 242, 103, 103);
rectangle(74, 83, 12, 12, 244, 192, 72);
rectangle(96, 83, 12, 12, 63, 194, 137);
rectangle(60, 140, 204, 350, 222, 232, 245);
rectangle(288, 140, 606, 86, 255, 255, 255);
rectangle(310, 161, 254, 12, 55, 89, 137);
rectangle(310, 186, 460, 8, 168, 188, 218);
rectangle(288, 248, 290, 240, 255, 255, 255);
rectangle(600, 248, 294, 240, 255, 255, 255);
for (let i = 0; i < 6; i++) {
  rectangle(82, 162 + i * 42, 144 - i * 12, 10, 99, 127, 165);
  rectangle(312, 274 + i * 31, 224 - i * 18, 9, 149, 174, 205);
}
for (let i = 0; i < 8; i++)
  rectangle(
    620 + i * 30,
    430 - (i % 4) * 31,
    18,
    34 + (i % 4) * 31,
    55,
    131,
    231,
  );
rectangle(360, 558, 240, 28, 42, 67, 103);
function responseFor(password, challenge) {
  const key = Buffer.alloc(8);
  Buffer.from(password).copy(key, 0, 0, 8);
  for (let n = 0; n < 8; n++) {
    let x = key[n],
      r = 0;
    for (let b = 0; b < 8; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    key[n] = r;
  }
  const cipher = createCipheriv(
    "des-ede3",
    Buffer.concat([key, key, key]),
    null,
  );
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(challenge), cipher.final()]);
}
const vnc = tcpServer((socket) => {
  nativeSockets.add(socket);
  state.connections++;
  state.active++;
  socket.on("error", () => {});
  socket.on("close", () => {
    nativeSockets.delete(socket);
    state.active--;
  });
  const apple = state.authMode === "ard";
  const resizable = state.resizeMode !== "unsupported";
  let width = WIDTH,
    height = HEIGHT,
    announcedResize = false;
  socket.write(apple ? "RFB 003.889\n" : "RFB 003.008\n");
  let data = Buffer.alloc(0),
    phase = "version",
    challenge,
    dh,
    painted = false;
  const rejectPassword = () => {
    const reason = Buffer.from("Incorrect VNC password"),
      header = Buffer.alloc(8);
    header.writeUInt32BE(1);
    header.writeUInt32BE(reason.length, 4);
    socket.end(Buffer.concat([header, reason]));
  };
  const paint = () => {
    const h = Buffer.alloc(16);
    h[0] = 0;
    h.writeUInt16BE(1, 2);
    h.writeUInt16BE(width, 8);
    h.writeUInt16BE(height, 10);
    h.writeInt32BE(0, 12);
    let frame = pixels;
    if (width !== WIDTH || height !== HEIGHT) {
      frame = Buffer.alloc(width * height * 4);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const source =
            (Math.floor((y * HEIGHT) / height) * WIDTH +
              Math.floor((x * WIDTH) / width)) *
            4;
          frame.writeUInt32LE(pixels.readUInt32LE(source), (y * width + x) * 4);
        }
    }
    socket.write(Buffer.concat([h, frame]));
    state.frames.push({ width, height, bytes: frame.length });
    painted = true;
  };
  const announceSize = (reason = 0, error = 0) => {
    const packet = Buffer.alloc(36);
    packet.writeUInt16BE(1, 2);
    packet.writeUInt16BE(reason, 4);
    packet.writeUInt16BE(error, 6);
    packet.writeUInt16BE(width, 8);
    packet.writeUInt16BE(height, 10);
    packet.writeInt32BE(-308, 12);
    packet[16] = 1;
    packet.writeUInt32BE(1, 20);
    packet.writeUInt16BE(width, 28);
    packet.writeUInt16BE(height, 30);
    socket.write(packet);
  };
  socket.on("data", (chunk) => {
    data = Buffer.concat([data, chunk]);
    while (data.length) {
      if (phase === "version") {
        if (data.length < 12) return;
        data = data.subarray(12);
        socket.write(Buffer.from([1, apple ? 30 : 2]));
        phase = "security";
      } else if (phase === "security") {
        if (data.length < 1) return;
        const selected = data[0];
        data = data.subarray(1);
        if (selected !== (apple ? 30 : 2)) return socket.destroy();
        if (apple) {
          dh = createDiffieHellman(getDiffieHellman("modp2").getPrime(), 2);
          const publicKey = dh.generateKeys(),
            prime = dh.getPrime(),
            header = Buffer.alloc(4);
          header.writeUInt16BE(2);
          header.writeUInt16BE(prime.length, 2);
          socket.write(Buffer.concat([header, prime, publicKey]));
          phase = "ard-password";
        } else {
          challenge = randomBytes(16);
          socket.write(challenge);
          phase = "password";
        }
      } else if (phase === "ard-password") {
        const keyLength = dh.getPrime().length;
        if (data.length < 128 + keyLength) return;
        try {
          const secret = dh.computeSecret(data.subarray(128, 128 + keyLength)),
            key = createHash("md5").update(secret).digest(),
            cipher = createDecipheriv("aes-128-ecb", key, null);
          cipher.setAutoPadding(false);
          const plain = Buffer.concat([
            cipher.update(data.subarray(0, 128)),
            cipher.final(),
          ]);
          const value = (offset) => {
            const field = plain.subarray(offset, offset + 64);
            return field.subarray(0, field.indexOf(0)).toString();
          };
          if (value(0) !== "vnc-user" || value(64) !== "vnc-test") {
            rejectPassword();
            return;
          }
        } catch {
          rejectPassword();
          return;
        }
        data = data.subarray(128 + keyLength);
        socket.write(Buffer.alloc(4));
        phase = "init";
        state.authenticated++;
        state.ardAuthenticated++;
      } else if (phase === "password") {
        if (data.length < 16) return;
        if (!data.subarray(0, 16).equals(responseFor("vnc-test", challenge))) {
          rejectPassword();
          return;
        }
        data = data.subarray(16);
        socket.write(Buffer.alloc(4));
        phase = "init";
        state.authenticated++;
      } else if (phase === "init") {
        data = data.subarray(1);
        const name = Buffer.from("VNC Test Desktop"),
          header = Buffer.alloc(24);
        header.writeUInt16BE(WIDTH);
        header.writeUInt16BE(HEIGHT, 2);
        header[4] = 32;
        header[5] = 24;
        header[7] = 1;
        header.writeUInt16BE(255, 8);
        header.writeUInt16BE(255, 10);
        header.writeUInt16BE(255, 12);
        header[14] = 16;
        header[15] = 8;
        header.writeUInt32BE(name.length, 20);
        socket.write(Buffer.concat([header, name]));
        phase = "ready";
      } else {
        const type = data[0];
        let size;
        if (type === 0) size = 20;
        else if (type === 2) {
          if (data.length < 4) return;
          size = 4 + data.readUInt16BE(2) * 4;
        } else if (type === 3) size = 10;
        else if (type === 4) size = 8;
        else if (type === 5) size = 6;
        else if (type === 6) {
          if (data.length < 8) return;
          size = 8 + data.readUInt32BE(4);
        } else if (type === 251) {
          if (data.length < 8) return;
          size = 8 + data[6] * 16;
        } else return socket.destroy();
        if (data.length < size) return;
        const message = data.subarray(0, size);
        data = data.subarray(size);
        if (type === 2) {
          const encodings = [];
          for (let offset = 4; offset < size; offset += 4)
            encodings.push(message.readInt32BE(offset));
          state.encodings.push(encodings);
          if (resizable && !announcedResize && encodings.includes(-308)) {
            announcedResize = true;
            announceSize();
          }
        }
        if (type === 251) {
          const request = {
            width: message.readUInt16BE(2),
            height: message.readUInt16BE(4),
          };
          state.resizeRequests.push(request);
          if (!resizable) return socket.destroy();
          if (state.resizeMode === "silent") continue;
          if (state.resizeMode === "reject") announceSize(1, 1);
          else {
            width = request.width;
            height = request.height;
            painted = false;
            announceSize(1, 0);
          }
        }
        if (type === 3 && (!painted || message[1] === 0)) paint();
        if (type === 4)
          state.keyEvents.push({
            down: !!message[1],
            key: message.readUInt32BE(4),
          });
        if (type === 5)
          state.pointerEvents.push({
            mask: message[1],
            x: message.readUInt16BE(2),
            y: message.readUInt16BE(4),
          });
      }
    }
  });
});
const vncPort = await listen(vnc);
const wss = new WebSocketServer({ noServer: true });
const upstream = createServer(async (req, res) => {
  const p = new URL(req.url, "http://fixture").pathname;
  let input = "";
  for await (const chunk of req) input += chunk;
  const send = (value, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  };
  if (p === "/__qa/vnc") {
    if (req.method === "POST") {
      const { authMode, resizeMode } = JSON.parse(input);
      if (authMode !== undefined && !["vnc", "ard"].includes(authMode))
        return send({ error: "Unsupported fixture authentication" }, 400);
      if (
        resizeMode !== undefined &&
        !["unsupported", "accept", "reject", "silent"].includes(resizeMode)
      )
        return send({ error: "Unsupported fixture resize mode" }, 400);
      if (authMode !== undefined) state.authMode = authMode;
      if (resizeMode !== undefined) state.resizeMode = resizeMode;
    }
    return send({
      ...state,
      port: vncPort,
      password: "vnc-test",
      session: C,
      agent: A,
    });
  }
  if (p === "/api/config") return send({ server_version: "v0.4.29" });
  if (p === "/api/me")
    return send({
      id: U,
      name: "VNC 开发自测",
      email: "vnc-fixture@example.invalid",
    });
  if (p === "/api/workspaces")
    return send([{ id: W, name: "隔离 VNC 测试", slug: "vnc-fixture" }]);
  if (p === "/api/agents") return send([agent, secondAgent, unboundAgent]);
  if (p === `/api/agents/${A}`) return send(agent);
  if (p === `/api/agents/${secondAgent.id}`) return send(secondAgent);
  if (p === "/api/runtimes")
    return send([
      runtime,
      { ...runtime, id: secondAgent.runtime_id, name: "第二台验证电脑" },
    ]);
  if (p === "/api/projects") return send({ projects: [], has_more: false });
  if (p === "/api/chat/sessions") return send([session]);
  if (p === `/api/chat/sessions/${C}`) return send(session);
  if (p === `/api/chat/sessions/${C}/messages/page`)
    return send({ messages, has_more: false });
  if (p === `/api/chat/sessions/${C}/draft-restores`)
    return send({ restores: [] });
  if (p === "/api/chat/pending-tasks") return send({ tasks: [] });
  if (p === `/api/chat/sessions/${C}/messages`) {
    if (req.method === "POST") {
      const message = JSON.parse(input);
      state.sentMessages.push(message.content);
      const row = {
        id: randomBytes(16).toString("hex"),
        chat_session_id: C,
        role: "user",
        content: message.content,
        created_at: new Date().toISOString(),
      };
      messages.push(row);
      return send({ ...row, message_id: row.id });
    }
    return send({ messages, has_more: false });
  }
  if (p.endsWith("/pending-task")) return send({ supports_queue: true });
  if (p === "/api/issues") return send({ issues: [], total: 0 });
  if (p === "/api/autopilots") return send({ autopilots: [], total: 0 });
  if (p === "/api/inbox/unread-count") return send({ count: 0 });
  if (
    p.endsWith("/skills") ||
    p.endsWith("/mcp-servers") ||
    ["/api/inbox", "/api/squads", "/api/working-agents"].includes(p)
  )
    return send([]);
  if (p.endsWith("/read")) return send({});
  return send({ error: `Missing fixture route: ${p}` }, 404);
});
upstream.on("upgrade", (req, socket, head) =>
  wss.handleUpgrade(req, socket, head, (ws) =>
    ws.on("message", () => ws.send(JSON.stringify({ type: "auth_ack" }))),
  ),
);
const upstreamPort = await listen(upstream);
await mkdir(".local", { recursive: true });
const dir = await mkdtemp(path.resolve(".local/vnc-browser-"));
await writeFile(
  path.join(dir, "groups.json"),
  JSON.stringify({ schema: 1, scopes: { [JSON.stringify(["vnc-browser-fixture", U, W])]: [group] } }),
  { mode: 0o600 },
);
const app = createGateway({
  connectionId: "vnc-browser-fixture",
  upstream: `http://127.0.0.1:${upstreamPort}`,
  storePath: path.join(dir, "groups.json"),
  distDir: path.resolve("dist"),
});
await listen(app, 4485);
console.log(
  JSON.stringify({
    url: `http://127.0.0.1:4485/#/chat/sessions/${C}`,
    token: "mul_vnc_fixture",
    vncPort,
    password: "vnc-test",
    controls: `http://127.0.0.1:${upstreamPort}/__qa/vnc`,
  }),
);
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  app.close();
  app.closeAllConnections();
  await app.gatewayClosed;
  for (const ws of wss.clients) ws.terminate();
  wss.close();
  for (const socket of nativeSockets) socket.destroy();
  await Promise.all([
    new Promise((r) => vnc.close(r)),
    new Promise((r) => {
      upstream.close(r);
      upstream.closeAllConnections();
    }),
  ]);
  await rm(dir, { recursive: true, force: true });
}
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
