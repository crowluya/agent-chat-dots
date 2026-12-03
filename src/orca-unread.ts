import { useCallback, useEffect, useState } from "react";
import { api, ApiError, jsonBody } from "./api";
import { sameSession } from "./browser-session";
import type { ManagementClient } from "./management-client";
import type { OrcaTarget } from "./orca-chat-model";
import { orcaRoute } from "./orca-chat-model";

type Identity = ManagementClient["context"];
export type OrcaUnreadRoom = { ids: string[]; count: number | null; revision: number };
type Rooms = Record<string, OrcaUnreadRoom>;
const empty: Rooms = {};

export function useOrcaUnread(identity: Identity | undefined) {
  const scope = identity ? JSON.stringify(identity) : "";
  const [state, setState] = useState<{ scope: string; rooms: Rooms }>();
  const update = useCallback((rooms: Rooms, replace: boolean) => {
    if (!identity || !sameSession(identity)) return;
    setState((previous) => {
      const current = previous?.scope === scope ? previous.rooms : empty;
      const next = replace ? {} as Rooms : { ...current };
      let changed = replace && Object.keys(current).length !== Object.keys(rooms).length;
      for (const [room, value] of Object.entries(rooms)) {
        const old = current[room];
        next[room] = old && old.revision >= value.revision ? old : value;
        if (next[room] !== old) changed = true;
      }
      return changed || previous?.scope !== scope ? { scope, rooms: next } : previous;
    });
  }, [identity, scope]);

  useEffect(() => {
    if (!identity || !scope) return;
    const workspace = identity.scopeId;
    const generation = identity.generation;
    const controller = new AbortController();
    const { signal } = controller;
    let probe = new AbortController();
    let source: EventSource | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let connected = false;
    let reading = false;

    const stop = () => {
      source?.close();
      source = undefined;
      clearTimeout(timer);
      clearTimeout(reconnect);
      timer = undefined;
      reconnect = undefined;
      connected = false;
      probe.abort();
    };
    const current = () => !signal.aborted && sameSession(identity) && !document.hidden;
    const denied = () => {
      update(empty, true);
      stop();
    };
    const poll = async () => {
      timer = undefined;
      if (!current() || connected || reading) return;
      reading = true;
      const request = new AbortController();
      probe = request;
      try {
        const rooms = await api<Rooms>("/app/orca/unread", workspace, {
          signal: AbortSignal.any([signal, request.signal, AbortSignal.timeout(16000)]),
        });
        if (!request.signal.aborted && current() && !connected) update(rooms, true);
      } catch (error) {
        if (request.signal.aborted || !current() || connected) return;
        if (error instanceof ApiError && [401, 403, 409].includes(error.status)) {
          denied();
          return;
        }
      } finally {
        reading = false;
      }
      if (current() && !connected) timer = setTimeout(() => void poll(), 6500);
    };
    const connect = () => {
      if (!current() || source) return;
      if (!generation || typeof EventSource === "undefined") {
        void poll();
        return;
      }
      const query = new URLSearchParams({ workspace_id: workspace, generation });
      const stream = new EventSource("/app/orca/unread/events?" + query);
      source = stream;
      stream.onmessage = (event) => {
        if (source !== stream || !current()) return;
        try {
          const rooms = JSON.parse(event.data) as Rooms;
          connected = true;
          clearTimeout(timer);
          timer = undefined;
          update(rooms, true);
        } catch {}
      };
      stream.onerror = () => {
        if (source !== stream || !current()) return;
        connected = false;
        if (!timer) void poll();
        if (stream.readyState === EventSource.CLOSED && !reconnect) {
          source = undefined;
          reconnect = setTimeout(() => {
            reconnect = undefined;
            connect();
          }, 15000);
        }
      };
    };
    const online = () => {
      stop();
      connect();
    };
    const visibility = () => {
      if (document.hidden) stop();
      else connect();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("online", online);
    connect();
    return () => {
      controller.abort();
      stop();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("online", online);
    };
  }, [identity, scope, update]);

  const markRead = useCallback(async (target: OrcaTarget, ids: string[]) => {
    if (!identity || !sameSession(identity) || !ids.length) return;
    const room = orcaRoute(target);
    const value = await api<OrcaUnreadRoom>("/app/orca/" + room + "/read", identity.scopeId, {
      ...jsonBody({ ids }),
      signal: AbortSignal.timeout(10000),
    });
    update({ [room]: value }, false);
  }, [identity, update]);

  const rooms = state?.scope === scope ? state.rooms : empty;
  return { rooms, markRead, hasUnread: Object.values(rooms).some((room) => room.ids.length > 0) };
}

export type OrcaUnreadState = ReturnType<typeof useOrcaUnread>;
