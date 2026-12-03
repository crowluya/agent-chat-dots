import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { multicaTransport } from "../server/providers/multica/transport.mjs";
import { listen, close } from "./helpers/management-fixture.mjs";

test("hourly release diagnostics require an explicit capability and clear it after backend failure or replacement", async (t) => {
  let flag = true,
    error = false,
    now = 1;
  const native = createServer((_req, res) => {
    res.writeHead(error ? 503 : 200, { "content-type": "application/json" });
    res.end(
      error
        ? "unavailable"
        : JSON.stringify({
            server_version: "v0.8.2",
            selected_day_hourly_usage_supported: flag,
          }),
    );
  });
  const transport = multicaTransport({
    target: new URL(await listen(native)),
    expectedVersion: "v0.8.2",
    now: () => now,
  });
  t.after(() => close(native));
  assert.equal(
    (await transport.inspectVersion()).selectedDayHourlyUsageSupported,
    true,
  );
  for (const missing of [undefined, false, "true", 1]) {
    flag = missing;
    now += 61000;
    assert.equal(
      (await transport.inspectVersion()).selectedDayHourlyUsageSupported,
      false,
    );
  }
  flag = true;
  now += 61000;
  assert.equal(
    (await transport.inspectVersion()).selectedDayHourlyUsageSupported,
    true,
  );
  error = true;
  now += 61000;
  assert.equal(
    (await transport.inspectVersion()).selectedDayHourlyUsageSupported,
    false,
  );
});
