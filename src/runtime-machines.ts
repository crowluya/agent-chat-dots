import type { Runtime } from "./api";
import { getLocale, t } from "./i18n.ts";

export type RuntimeMachine = {
  key: string;
  name: string;
  runtimes: Runtime[];
};

// Multica appends the provider version to the host name, e.g. "Studio · codex-cli 1.2".
function machineName(runtime: Runtime) {
  return runtime.device_info?.split(" · ", 1)[0].trim() || "";
}

export function runtimeMachines(runtimes: Runtime[]): RuntimeMachine[] {
  const groups = new Map<string, RuntimeMachine>();
  for (const runtime of runtimes) {
    const host = machineName(runtime);
    const daemon = runtime.daemon_id?.trim();
    const cloud = runtime.runtime_mode === "cloud";
    const key = daemon
      ? "daemon:" + daemon
      : JSON.stringify([
          cloud ? "cloud" : "local",
          runtime.owner_id,
          host.toLowerCase(),
        ]);
    let machine = groups.get(key);
    if (!machine) {
      machine = { key, name: host, runtimes: [] };
      groups.set(key, machine);
    }
    if (!machine.name && host) machine.name = host;
    machine.runtimes.push(runtime);
  }
  const machines = Array.from(groups.values());
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const machine of machines) {
    if (!machine.name)
      machine.name =
        machine.runtimes[0].runtime_mode === "cloud"
          ? t("云端运行时")
          : t("未上报设备");
    if (names.has(machine.name)) duplicates.add(machine.name);
    names.add(machine.name);
  }
  for (const machine of machines) {
    if (duplicates.has(machine.name)) {
      const first = machine.runtimes[0];
      machine.name +=
        " · " + (first.daemon_id || first.owner_id || first.id).slice(-6);
    }
  }
  return machines.sort((a, b) =>
    a.name.localeCompare(b.name, getLocale(), { numeric: true }),
  );
}

export function filterMachines(
  machines: RuntimeMachine[],
  search: string,
  status: string,
) {
  const query = search.trim().toLowerCase();
  if (!query && !status) return machines;
  return machines.flatMap((machine) => {
    const hostMatch = machine.name.toLowerCase().includes(query);
    const runtimes = machine.runtimes.filter(
      (r) =>
        (!status || r.status === status) &&
        (hostMatch ||
          [r.name, r.custom_name, r.provider, r.device_info].some((value) =>
            value?.toLowerCase().includes(query),
          )),
    );
    return runtimes.length ? [{ ...machine, runtimes }] : [];
  });
}
