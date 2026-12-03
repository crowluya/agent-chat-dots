import type {
  Context,
  Identity,
  ManagementSession,
  Capabilities,
  IssueOptions,
  Issue,
  Comment,
  Page,
  IssueQuery,
  IssuePatch,
  IssueCreate,
  Intent,
  WriteResult,
  Bootstrap,
  AgentProfile,
  AgentProfileInput,
  Project,
  AgentCreationForm,
  CreationConfiguration,
} from "../contracts/management/index.ts";
import { applicationRequest } from "./app-transport.ts";
import {
  installSession,
  installLegacyStorageBinding,
} from "./browser-session.ts";

export { ManagementError } from "./management-error.ts";
export const managementKey = (
  context: Context,
  kind: string,
  id: unknown = "",
) =>
  JSON.stringify([
    context.connectionId,
    context.principalId,
    context.scopeId,
    context.generation,
    kind,
    id,
  ]);
export { storageKey } from "./bound-storage.ts";
export const cachePrincipal = (
  context: Pick<Context, "connectionId" | "principalId" | "generation">,
) =>
  JSON.stringify([
    context.connectionId,
    context.principalId,
    context.generation,
  ]);
// Chat display snapshots survive a fresh login; request/metrics identities above
// retain generation fencing. Workspace remains part of each history key.
export const chatCachePrincipal = (
  context: Pick<Context, "connectionId" | "principalId">,
) => JSON.stringify([context.connectionId, context.principalId]);
export const can = (capabilities: Capabilities, operation: string) =>
  capabilities[operation]?.available === true;

const request = <T>(
  path: string,
  identity?: Identity,
  scopeId?: string,
  data?: unknown,
  method = "GET",
  signal?: AbortSignal,
) =>
  applicationRequest<T>(
    `/app/management${path}`,
    identity,
    scopeId,
    data,
    method,
    signal,
  );
export const readManagementSession = (signal?: AbortSignal) =>
  request<ManagementSession>(
    "/session",
    undefined,
    undefined,
    undefined,
    "GET",
    signal,
  );
export function activateManagementSession(result: ManagementSession) {
  installSession(result.identity);
  installLegacyStorageBinding(result.legacyStorageConnectionId || null);
}
export async function managementSession() {
  const result = await readManagementSession();
  activateManagementSession(result);
  return result;
}
export function managementClient(context: Context) {
  const get = <T>(path: string, signal?: AbortSignal) =>
    request<T>(path, context, context.scopeId, undefined, "GET", signal);
  const write = <T>(path: string, data: unknown, method = "POST") =>
    request<WriteResult<T>>(path, context, context.scopeId, data, method);
  const issuePath = (id: string) => `/issues/${encodeURIComponent(id)}`;
  return {
    context,
    bootstrap: (signal?: AbortSignal) => get<Bootstrap>("/bootstrap", signal),
    agents: (cursor?: string, signal?: AbortSignal) =>
      get<Page<AgentProfile>>(
        `/agents${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
        signal,
      ),
    agent: (id: string, signal?: AbortSignal) =>
      get<AgentProfile>(`/agents/${encodeURIComponent(id)}`, signal),
    creationForm: (signal?: AbortSignal) =>
      get<AgentCreationForm>("/agent-creation-form", signal),
    createAgent: (
      profile: AgentProfileInput,
      configuration?: CreationConfiguration,
      intent: Intent = "management_only",
    ) => write<AgentProfile>("/agents", { profile, configuration, intent }),
    updateAgent: (
      id: string,
      profile: AgentProfileInput,
      intent: Intent = "management_only",
    ) =>
      write<AgentProfile>(
        `/agents/${encodeURIComponent(id)}`,
        { ...profile, intent },
        "PATCH",
      ),
    projects: (cursor?: string, signal?: AbortSignal) =>
      get<Page<Project>>(
        `/projects${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
        signal,
      ),
    project: (id: string, signal?: AbortSignal) =>
      get<Project>(`/projects/${encodeURIComponent(id)}`, signal),
    options: (signal?: AbortSignal) =>
      get<IssueOptions>("/issue-options", signal),
    issues: (query: IssueQuery, signal?: AbortSignal) =>
      get<Page<Issue>>(
        `/issues?${new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined) as [string, string][])}`,
        signal,
      ),
    issue: (id: string, signal?: AbortSignal) =>
      get<Issue>(issuePath(id), signal),
    comments: (id: string, cursor?: string, signal?: AbortSignal) =>
      get<Page<Comment>>(
        `${issuePath(id)}/comments${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
        signal,
      ),
    createIssue: (data: IssueCreate) => write<Issue>("/issues", data),
    updateIssue: (id: string, patch: IssuePatch, intent: Intent) =>
      write<Issue>(issuePath(id), { patch, intent }, "PATCH"),
    addComment: (id: string, content: string, intent: Intent) =>
      write<Comment>(`${issuePath(id)}/comments`, { content, intent }),
  };
}
export type ManagementClient = ReturnType<typeof managementClient>;
