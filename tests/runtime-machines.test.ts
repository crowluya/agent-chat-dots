import assert from "node:assert/strict";
import test from "node:test";
import { runtimeMachines, filterMachines } from "../src/runtime-machines.ts";

const base = {
  id: "1",
  provider: "codex",
  name: "Codex",
  device_info: "Office · codex-cli 1.2",
  status: "online",
  daemon_id: "daemon-1",
};
const second = {
  ...base,
  id: "2",
  provider: "claude",
  name: "Claude",
  custom_name: "Review",
  device_info: "Office · 3.0 · stable",
  status: "offline",
};

test("machine identity ignores CLI versions, provider and order but distinguishes same-name hosts", () => {
  const twin = { ...base, id: "3", daemon_id: "daemon-2" };
  const machines = runtimeMachines([base, twin, second]);
  assert.equal(machines.length, 2);
  assert.notEqual(machines[0].name, machines[1].name);
  assert.deepEqual(machines[0].runtimes, [base, second]);
  assert.deepEqual(
    runtimeMachines([twin, second, base]).map((m) => m.key),
    machines.map((m) => m.key),
  );
  assert.equal(
    runtimeMachines([{ ...base, device_info: "Renamed" }])[0].key,
    machines[0].key,
  );
});

test("without daemon IDs, group by owner and host and keep cloud separate", () => {
  const a = { ...base, daemon_id: null };
  const b = { ...second, daemon_id: null };
  const machines = runtimeMachines([
    a,
    b,
    { ...a, id: "3", owner_id: "other" },
    { ...a, id: "4", runtime_mode: "cloud" },
    { ...a, id: "5", device_info: "" },
  ]);
  assert.equal(machines.length, 4);
  assert.deepEqual(machines.find((m) => m.runtimes.length === 2)?.runtimes, [
    a,
    b,
  ]);
  assert.ok(machines.every((m) => m.name));
});

test("machine search, individual provider matches and status filtering compose without losing rows", () => {
  const machines = runtimeMachines([base, second]);
  assert.deepEqual(filterMachines(machines, " office ", "")[0].runtimes, [
    base,
    second,
  ]);
  assert.deepEqual(filterMachines(machines, "OFFICE", "offline")[0].runtimes, [
    second,
  ]);
  assert.deepEqual(filterMachines(machines, "review", "")[0].runtimes, [
    second,
  ]);
  assert.deepEqual(filterMachines(machines, "codex", "offline"), []);
  assert.deepEqual(filterMachines(machines, "", ""), machines);
});

test("missing device information on one runtime does not hide the host reported by its peers", () => {
  const [machine] = runtimeMachines([{ ...base, device_info: "" }, second]);
  assert.equal(machine.name, "Office");
  assert.equal(machine.runtimes.length, 2);
});
