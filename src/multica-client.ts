import type {
  Context,
  Bootstrap,
  AgentProfile,
  CreationConfiguration,
  WriteResult,
} from "../contracts/management/index.ts";
import type { Agent, Project, Runtime, ChatSession } from "./api";
import { applicationRequest } from "./app-transport.ts";

type RuntimeViews = { agents: Partial<Agent>[]; runtimes: Runtime[] };
export type BindingItem = { id: string; name: string; enabled?: boolean };
export function multicaClient(context: Context) {
  const get = <T>(path: string, signal?: AbortSignal) =>
    applicationRequest<T>(
      `/app/extensions/multica${path}`,
      context,
      context.scopeId,
      undefined,
      "GET",
      signal,
    );
  const write = <T>(path: string, data: unknown, method = "POST") =>
    applicationRequest<WriteResult<T>>(
      `/app/extensions/multica${path}`,
      context,
      context.scopeId,
      data,
      method,
    );
  const agent = (id: string) => `/agents/${encodeURIComponent(id)}`;
  return {
    bootstrap: (signal?: AbortSignal) =>
      get<RuntimeViews>("/bootstrap", signal),
    configuration: (id: string, signal?: AbortSignal) =>
      get<CreationConfiguration>(`${agent(id)}/configuration`, signal),
    updateConfiguration: (id: string, configuration: CreationConfiguration) =>
      write<AgentProfile>(`${agent(id)}/configuration`, configuration, "PATCH"),
    lifecycle: (id: string, action: "archive" | "restore") =>
      write<AgentProfile>(`${agent(id)}/lifecycle`, { action }),
    tasks: (id: string, signal?: AbortSignal) =>
      get<{ id: string; status: string; created_at: string; error?: string }[]>(
        `${agent(id)}/tasks`,
        signal,
      ),
    startChat: (agentId: string, title: string) =>
      write<ChatSession>("/chats", { agentId, title }),
    library: (kind: "skills" | "mcp-servers", signal?: AbortSignal) =>
      get<BindingItem[]>(`/library/${kind}`, signal),
    bindings: (
      id: string,
      kind: "skills" | "mcp-servers",
      signal?: AbortSignal,
    ) => get<BindingItem[]>(`${agent(id)}/bindings/${kind}`, signal),
    changeBinding: (
      id: string,
      kind: "skills" | "mcp-servers",
      action: "add" | "remove" | "toggle",
      itemId: string,
      enabled?: boolean,
    ) =>
      write<{ changed: true }>(`${agent(id)}/bindings/${kind}`, {
        action,
        itemId,
        enabled,
      }),
  };
}
// The compatibility view is consumed only by the existing Multica chat/runtime
// modules. Core pages use application profiles and never this native view.
export function legacyMulticaContext(
  bootstrap: Bootstrap,
  extension?: RuntimeViews,
) {
  const agents: Agent[] = extension
    ? bootstrap.agents.map((a) => ({
        id: a.id,
        name: a.name,
        description: a.description,
        instructions: a.instructions ?? "",
        status: a.status,
        archived_at: a.archivedAt || undefined,
        owner_id: a.ownerId || undefined,
        avatar_url: a.avatarUrl,
        runtime_id: "",
        model: "",
        ...extension.agents.find((r) => r.id === a.id),
      }))
    : [];
  const projects: Project[] = extension
    ? bootstrap.projects.map((p) => ({
        id: p.id,
        title: p.title,
        description: p.description,
        status: p.status,
        priority: p.priority || undefined,
        issue_count: p.issueCount ?? 0,
        done_count: p.doneCount ?? 0,
        resource_count: p.resourceCount ?? undefined,
        updated_at: p.updatedAt,
      }))
    : [];
  return { agents, projects, runtimes: extension?.runtimes || [] };
}
