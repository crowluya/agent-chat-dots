import { managementKey } from "./management-client";
import {
  beginNativeRead,
  emptyNativeRead,
  failNativeRead,
} from "./native-read-state";
import { useEffect, useState } from "react";
import { api, errorText } from "./api";
import { usePageVisible } from "./use-viewport";
import type { AppContext } from "./live";

type Flight = {
  request: Promise<unknown>;
  controller: AbortController;
  users: number;
  settled: boolean;
};
const reads = new Map<string, { at: number; request: Promise<unknown> }>();
const pendingReads = new Map<string, Flight>();
export function useNative<T>(
  endpoint: string | null,
  ctx: AppContext,
  initial: T,
  revision = 0,
  load?: (signal: AbortSignal) => Promise<T>,
  reconcile?: (previous: T, incoming: T) => T,
  pollMs = 15000,
  enabled = true,
) {
  const pageVisible = usePageVisible();
  const canRead = enabled && pageVisible;
  const [tick, setTick] = useState(0);
  const key = managementKey(ctx.management.client.context, "native", [
    endpoint,
    ctx.dataVersion,
    revision,
    pollMs,
    tick,
  ]);
  const identity = managementKey(
    ctx.management.client.context,
    "native",
    endpoint,
  );
  const [state, setState] = useState(() =>
    emptyNativeRead("", initial, !!endpoint),
  );
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();
    if (!endpoint) {
      setState(emptyNativeRead(identity, initial, false));
      return;
    }
    if (!canRead) return;
    setState((s) => beginNativeRead(s, identity, initial));
    const cached = reads.get(key);
    let request =
      cached && Date.now() - cached.at < (pollMs || 30000)
        ? cached.request
        : undefined;
    let flight: Flight | undefined;
    const flightKey = JSON.stringify([identity, ctx.dataVersion, revision]);
    if (!request) {
      flight = pendingReads.get(flightKey);
      if (!flight) {
        const controller = new AbortController();
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(65000),
        ]);
        request = load
          ? load(signal)
          : api<T>(endpoint, ctx.workspace.id, {
              signal,
              requestPriority: "background",
            });
        flight = { request, controller, users: 0, settled: false };
        pendingReads.set(flightKey, flight);
        const pending = flight;
        const clear = () => {
          pending.settled = true;
          if (pendingReads.get(flightKey) === pending)
            pendingReads.delete(flightKey);
        };
        request.then(clear, clear);
      }
      request = flight.request;
      reads.set(key, { at: Date.now(), request });
      if (reads.size > 250) reads.delete(reads.keys().next().value!);
      const started = request;
      request.catch(() => {
        if (reads.get(key)?.request === started) reads.delete(key);
      });
    } else {
      flight = pendingReads.get(flightKey);
    }
    if (flight) flight.users++;
    request
      .then((data) => {
        if (active)
          setState((previous) => ({
            identity,
            data:
              reconcile && previous.identity === identity && previous.hasData
                ? reconcile(previous.data, data as T)
                : (data as T),
            error: "",
            loading: false,
            refreshing: false,
            hasData: true,
            settled: true,
            stale: false,
          }));
      })
      .catch((error) => {
        if (active)
          setState((s) =>
            failNativeRead(
              s,
              identity,
              initial,
              errorText(error),
              error?.status,
            ),
          );
      })
      .finally(() => {
        // Poll only after settlement. A timer tick must never cancel its own
        // slow/queued request; navigation and identity changes still cancel.
        if (active && pollMs > 0)
          timer = setTimeout(
            () => setTick((v) => v + 1),
            Math.max(0, pollMs - (Date.now() - startedAt)),
          );
      });
    return () => {
      active = false;
      clearTimeout(timer);
      if (flight && --flight.users === 0 && !flight.settled) {
        flight.controller.abort();
        if (pendingReads.get(flightKey) === flight)
          pendingReads.delete(flightKey);
        if (reads.get(key)?.request === flight.request) reads.delete(key);
      }
    };
  }, [key, endpoint, canRead]);
  return state.identity === identity
    ? state
    : emptyNativeRead(identity, initial, !!endpoint);
}
