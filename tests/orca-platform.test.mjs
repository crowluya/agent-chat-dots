import { once } from "node:events";
import { WebSocketServer } from "ws";
import { OrcaPaired } from "../server/providers/orca/paired.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import {
  defaultMetadataFile,
  matchesLocalPipe,
} from "../server/providers/orca/transport.mjs";

test("Orca discovers local metadata in each platform's user configuration", () => {
  const file = "orca-runtime.json";
  assert.equal(
    defaultMetadataFile("darwin", {}, "/home/me"),
    "/home/me/Library/Application Support/Orca/" + file,
  );
  assert.equal(
    defaultMetadataFile("linux", {}, "/home/me"),
    "/home/me/.config/orca/" + file,
  );
  assert.equal(
    defaultMetadataFile("linux", { XDG_CONFIG_HOME: "relative" }, "/home/me"),
    "/home/me/.config/orca/" + file,
  );
  assert.equal(
    defaultMetadataFile("linux", { XDG_CONFIG_HOME: "/data/conf" }, "/home/me"),
    "/data/conf/orca/" + file,
  );
  assert.equal(
    defaultMetadataFile("win32", { APPDATA: "D:\\Roaming" }, "C:\\Me"),
    "D:\\Roaming\\Orca\\" + file,
  );
  assert.equal(
    defaultMetadataFile("win32", {}, "C:\\Me"),
    "C:\\Me\\AppData\\Roaming\\Orca\\" + file,
  );
});

test("Orca matches only the exact local pipe belonging to the runtime", () => {
  const endpoint = String.raw`\\.\pipe\orca-234-abcd`;
  assert.ok(matchesLocalPipe(endpoint, 234, "abcd1234"));
  assert.ok(!matchesLocalPipe(endpoint, 235, "abcd1234"));
  assert.ok(!matchesLocalPipe(endpoint, 234, "wrong"));
  for (const other of [
    endpoint + "extra",
    endpoint.replace(".", "server"),
    "C:\\pipe\\orca-234-abcd",
    "",
  ]) {
    assert.ok(!matchesLocalPipe(other, 234, "abcd1234"));
  }
});

test("Orca pairing starts with Node alone and does not submit a request before the runtime is ready", async (t) => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const deviceToken = "local-test-pairing-token";
  const client = new OrcaPaired({
    endpoint: `ws://127.0.0.1:${server.address().port}`,
    deviceToken,
    publicKeyB64: Buffer.alloc(32, 7).toString("base64"),
  });
  t.after(async () => {
    client.close();
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  });
  let hello;
  server.once("connection", (socket) => {
    socket.once("message", (data) => {
      hello = data.toString();
      socket.close();
    });
  });
  await assert.rejects(
    client.call("bots.list", {}, "fixture", { timeout: 5000, mutation: true }),
    {
      code: "orca_pairing",
      outcome: "not_submitted",
    },
  );
  assert.ok(hello);
  assert.ok(!hello.includes(deviceToken));
  assert.ok(!hello.includes("bots.list"));
});
