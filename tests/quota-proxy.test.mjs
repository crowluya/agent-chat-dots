import assert from "node:assert/strict";
import { createServer } from "node:http";
import { connect } from "node:net";
import { once } from "node:events";
import test from "node:test";
import { createQuotaProxy } from "../server/quota-proxy.mjs";

test("quota proxy is optional and invalid URLs do not disclose credentials", () => {
  assert.equal(createQuotaProxy({}), undefined);
  assert.throws(
    () => createQuotaProxy({ APP_QUOTA_PROXY: "ftp://user:secret@localhost" }),
    { message: "Quota proxy must be a valid HTTP or HTTPS proxy URL" },
  );
});

test("quota traffic uses the explicit proxy even when HTTPS_PROXY is also set", async () => {
  const origin = createServer((_request, response) => response.end("quota"));
  origin.listen(0, "127.0.0.1");
  await once(origin, "listening");
  const port = origin.address().port;
  const sockets = new Set();
  let connections = 0;
  const proxy = createServer();
  proxy.on("connect", (request, downstream, head) => {
    if (request.url !== `127.0.0.1:${port}`) {
      downstream.destroy();
      return;
    }
    connections += 1;
    const upstream = connect(port, "127.0.0.1", () => {
      downstream.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      downstream.pipe(upstream).pipe(downstream);
    });
    for (const socket of [downstream, upstream]) {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    }
    downstream.on("error", () => upstream.destroy());
    upstream.on("error", () => downstream.destroy());
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const quota = createQuotaProxy({
    APP_QUOTA_PROXY: `http://127.0.0.1:${proxy.address().port}`,
    HTTPS_PROXY: "http://127.0.0.1:1",
  });
  try {
    const response = await quota.fetcher(`http://127.0.0.1:${port}/usage`, {
      signal: AbortSignal.timeout(3000),
    });
    assert.equal(await response.text(), "quota");
    assert.equal(connections, 1);
  } finally {
    await quota.close();
    for (const socket of sockets) socket.destroy();
    proxy.close();
    origin.close();
  }
});
