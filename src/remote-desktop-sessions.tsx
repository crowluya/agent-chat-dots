import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { Agent, ChatSession, Group } from "./api";
import type { AppContext } from "./live";
import { RemoteDesktop } from "./remote-desktop";

type DesktopRequest = {
  scope: string;
  agent: Agent;
  session?: ChatSession;
  group?: Group;
};
type Entry = DesktopRequest & {
  key: string;
  runtimeID: string;
  host: HTMLDivElement;
};
type Scope = { visible: boolean; agentID: string };
type State = { scopes: Record<string, Scope>; entries: Entry[] };
type Slot = { scope: string; node: HTMLDivElement };
type DesktopSessions = {
  scopes: Record<string, Scope>;
  show: (request: DesktopRequest) => void;
  hide: (scope: string) => void;
  syncGroups: (groups: Group[]) => void;
  attach: (scope: string, node: HTMLDivElement) => () => void;
};
const Context = createContext<DesktopSessions | null>(null);

export function useRemoteDesktops() {
  const value = useContext(Context);
  if (!value) throw Error("RemoteDesktopProvider is required");
  return value;
}

// The authenticated workspace owns connections. Chat routes only supply a slot
// for their desktop. Portals always target the same host node; moving that node
// preserves the mounted noVNC client, socket, authentication and framebuffer.
export function RemoteDesktopProvider({
  ctx,
  children,
}: {
  ctx: AppContext;
  children: ReactNode;
}) {
  const [state, setState] = useState<State>({ scopes: {}, entries: [] });
  const [slot, setSlot] = useState<Slot | null>(null);
  const parking = useRef<HTMLDivElement>(null);
  const hosts = useRef(new Set<HTMLDivElement>());
  const show = useCallback((request: DesktopRequest) => {
    if (!request.agent.runtime_id) return;
    setState((previous) => {
      const key = `${request.scope}:${request.agent.id}:${request.agent.runtime_id}`;
      const existing = previous.entries.find((entry) => entry.key === key);
      const host = existing?.host || document.createElement("div");
      host.className = "remote-desktop-host";
      hosts.current.add(host);
      return {
        scopes: {
          ...previous.scopes,
          [request.scope]: { visible: true, agentID: request.agent.id },
        },
        entries: existing
          ? previous.entries
          : [
              ...previous.entries,
              { ...request, key, runtimeID: request.agent.runtime_id!, host },
            ],
      };
    });
  }, []);
  const hide = useCallback((scope: string) => {
    setState((previous) => ({
      ...previous,
      scopes: {
        ...previous.scopes,
        [scope]: { ...previous.scopes[scope], visible: false },
      },
    }));
  }, []);
  const close = useCallback((scope: string) => {
    setState((previous) => ({
      scopes: {
        ...previous.scopes,
        [scope]: { ...previous.scopes[scope], visible: false },
      },
      entries: previous.entries.filter((entry) => entry.scope !== scope),
    }));
  }, []);
  const attach = useCallback((scope: string, node: HTMLDivElement) => {
    setSlot({ scope, node });
    return () =>
      setSlot((current) => (current?.node === node ? null : current));
  }, []);
  const syncGroups = useCallback((groups: Group[]) => {
    setState((previous) => {
      let changed = false;
      const entries = previous.entries.flatMap((entry) => {
        const group = groups.find((group) => group.id === entry.group?.id);
        if (!group) return [entry]; // Lists may be filtered or still loading.
        if (
          group.status === "archived" ||
          !group.agent_ids.includes(entry.agent.id)
        ) {
          changed = true;
          return [];
        }
        if (JSON.stringify(group) === JSON.stringify(entry.group))
          return [entry];
        changed = true;
        return [{ ...entry, group }];
      });
      return changed ? { ...previous, entries } : previous;
    });
  }, []);
  const valid = (entry: Entry) =>
    ctx.agents.some(
      (agent) =>
        agent.id === entry.agent.id && agent.runtime_id === entry.runtimeID,
    );
  const entries = state.entries.filter(valid);
  // Runtime rebinding or loss of native Agent access destroys the old client.
  // The gateway independently rechecks session/group access for every stream.
  useEffect(() => {
    setState((previous) => {
      const entries = previous.entries.filter(valid);
      return entries.length === previous.entries.length
        ? previous
        : { ...previous, entries };
    });
  }, [ctx.agents]);
  const scopes = Object.fromEntries(
    Object.entries(state.scopes).map(([scope, value]) => [
      scope,
      {
        ...value,
        visible:
          value.visible &&
          entries.some(
            (entry) =>
              entry.scope === scope && entry.agent.id === value.agentID,
          ),
      },
    ]),
  );
  const active = (entry: Entry) =>
    !!slot &&
    slot.scope === entry.scope &&
    scopes[entry.scope]?.visible &&
    scopes[entry.scope]?.agentID === entry.agent.id;
  useLayoutEffect(() => {
    if (!parking.current) return;
    for (const entry of entries) {
      const destination = active(entry) ? slot!.node : parking.current;
      if (entry.host.parentNode !== destination)
        destination.appendChild(entry.host);
    }
    for (const host of hosts.current) {
      if (!entries.some((entry) => entry.host === host)) {
        host.remove();
        hosts.current.delete(host);
      }
    }
  });
  useEffect(
    () => () => {
      for (const host of hosts.current) host.remove();
      hosts.current.clear();
    },
    [],
  );
  return (
    <Context.Provider value={{ scopes, show, hide, syncGroups, attach }}>
      {children}
      <div ref={parking} style={{ display: "none" }} aria-hidden="true" />
      {entries.map((entry) => {
        const agent = ctx.agents.find((agent) => agent.id === entry.agent.id)!;
        const members = entry.group
          ? entry.group.agent_ids
              .map((id) => ctx.agents.find((agent) => agent.id === id))
              .filter((agent): agent is Agent => !!agent?.runtime_id)
          : undefined;
        return createPortal(
          <RemoteDesktop
            ctx={ctx}
            session={entry.session}
            group={entry.group}
            members={members}
            onAgentChange={
              members
                ? (id) => {
                    const agent = members.find((agent) => agent.id === id);
                    if (agent) show({ ...entry, agent });
                  }
                : undefined
            }
            agent={agent}
            runtime={ctx.runtimes.find(
              (runtime) => runtime.id === entry.runtimeID,
            )}
            active={active(entry)}
            onClose={() => close(entry.scope)}
          />,
          entry.host,
          entry.key,
        );
      })}
    </Context.Provider>
  );
}

export function RemoteDesktopSlot({ scope }: { scope: string }) {
  const node = useRef<HTMLDivElement>(null);
  const { attach } = useRemoteDesktops();
  useLayoutEffect(() => {
    if (node.current) return attach(scope, node.current);
  }, [attach, scope]);
  return <div className="remote-desktop-slot" ref={node} />;
}
