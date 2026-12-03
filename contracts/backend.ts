/** Design contract only. No adapter or application is implemented by this file.
 * Provider-native DTOs and credentials stay server-side.
 */
export type Id = string;
export type Cursor = string;
export type ProviderKind = "multica" | "paperclip";
export type EntityKind =
  | "scope" | "agent" | "team" | "project" | "workItem" | "execution"
  | "automation" | "automationRun" | "conversation" | "tool" | "runtime" | "attachment";

/** Server-side reference. Web receives only an authorized projection and app ID. */
export interface ProviderRef {
  connectionId: Id;
  scopeId: Id;
  kind: EntityKind;
  nativeId: string;
}
export interface Context {
  principalId: Id;
  connectionId: Id;
  scopeId: Id;
  requestId: string;
  signal?: AbortSignal;
}
export interface Coverage {
  state: "complete" | "partial" | "unknown";
  reasons: string[];
}
export interface Page<T> {
  items: T[];
  nextCursor: Cursor | null;
  total: number | null;
  coverage: Coverage;
  asOf: string;
}
export interface Query {
  q?: string; // metadata only, never message or attachment bodies
  limit: number;
  cursor?: Cursor;
}
export interface Capability {
  key: string;
  state: "native" | "app" | "partial" | "unsupported" | "unverified";
  canRead: boolean;
  canWrite: boolean;
  canExecute: boolean;
  limitations: string[];
}
export interface Entity {
  id: Id;
  ref: ProviderRef;
  displayName: string;
}
export interface Scope extends Entity { nativeSlug?: string; }
export interface Agent extends Entity {
  description?: string;
  labels: string[];
  nativeStatus: string;
  presence: "available" | "running" | "offline" | "unknown";
}
export interface Team extends Entity { memberAgentIds: Id[]; leaderId?: Id; }
export interface Project extends Entity { description?: string; nativeStatus: string; }
export interface Resource { id: Id; kind: string; label: string; safeLocation?: string; }
export interface WorkItem extends Entity {
  identifier: string;
  projectId: Id | null;
  nativeStatus: string;
  category: "backlog" | "todo" | "active" | "review" | "done" | "blocked" | "cancelled" | "unknown";
  assignee: { kind: "human" | "agent" | "team"; id: Id } | null;
  updatedAt: string;
}
export interface Execution extends Entity {
  nativeKind: string;
  state: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "unknown";
  workItemId?: Id;
  conversationId?: Id;
  completedAt?: string;
}
export interface Automation extends Entity { nativeStatus: string; }
export interface AutomationRun extends Entity { executionId?: Id; nativeStatus: string; }
export interface Tool extends Entity {
  kind: "mcp" | "skill";
  configurationState: "configured" | "notConfigured" | "unknown";
  executionReadiness: "ready" | "missingDependencies" | "unknown";
}
export interface Runtime extends Entity {
  deviceId?: string;
  deviceName?: string;
  nativeStatus: string;
  version?: string;
}
export interface Attachment extends Entity { filename: string; contentType: string; bytes: number; }
export interface Message {
  id: Id;
  conversationId: Id;
  author: { kind: "human" | "agent" | "system"; id?: Id };
  content: string;
  attachmentIds: Id[];
  workItemIds: Id[];
  executionId?: Id;
  sourceRef?: ProviderRef;
  createdAt: string;
}
export interface Conversation extends Entity {
  kind: "direct" | "group" | "system";
  pinned: boolean;
  archived: boolean;
  muted: boolean;
}
export interface DomainEvent {
  id: Id;
  sequence: string;
  connectionId: Id;
  scopeId: Id;
  type: string;
  entityId: Id;
  occurredAt: string;
  payload: Readonly<Record<string, unknown>>; // per-type schema validation required
}
export interface CommandReceipt<T> {
  commandId: Id;
  state: "accepted" | "running" | "succeeded" | "failed" | "cancelled" | "unknown";
  result?: T;
  executionIds: Id[];
  upstreamRefs: ProviderRef[];
}
export interface MutationContext extends Context { idempotencyKey: string; expectedVersion?: string; }
export type ErrorCode =
  | "UNAUTHENTICATED" | "FORBIDDEN" | "NOT_FOUND" | "VALIDATION" | "CONFLICT"
  | "RATE_LIMITED" | "VERSION_MISMATCH" | "CAPABILITY_UNAVAILABLE"
  | "UPSTREAM_UNAVAILABLE" | "UNKNOWN_OUTCOME";
export interface DomainError { code: ErrorCode; message: string; requestId: string; retryable: boolean; }

export interface AuthPort {
  // Auth details are provider-specific, but return only an application session view.
  methods(connectionId: Id): Promise<string[]>;
  begin(connectionId: Id, input: Readonly<Record<string, unknown>>): Promise<{ challengeId: Id }>;
  complete(challengeId: Id, input: Readonly<Record<string, unknown>>): Promise<{ principalId: Id }>;
  logout(principalId: Id, connectionId: Id): Promise<void>;
}
export interface ScopePort { list(ctx: Omit<Context, "scopeId">): Promise<Page<Scope>>; }
export interface AgentPort {
  list(ctx: Context, query: Query): Promise<Page<Agent>>;
  get(ctx: Context, id: Id): Promise<Agent>;
  create(ctx: MutationContext, input: { name: string; description?: string; providerConfiguration: Readonly<Record<string, unknown>> }): Promise<CommandReceipt<Agent>>;
  update(ctx: MutationContext, id: Id, input: { name?: string; description?: string; providerConfiguration?: Readonly<Record<string, unknown>> }): Promise<CommandReceipt<Agent>>;
}
// providerConfiguration must pass a registered provider/version schema; never arbitrary passthrough.
export interface TeamPort {
  list(ctx: Context, query: Query): Promise<Page<Team>>;
  get(ctx: Context, id: Id): Promise<Team>;
}
export interface WorkQuery extends Query {
  audience: "all" | "humans" | "agents";
  filters: { projectIds?: Id[]; statuses?: string[]; priorities?: string[]; assigneeIds?: Id[]; labelIds?: Id[] };
  groupBy?: "status" | "assignee" | "project";
}
export interface WorkItemPort {
  query(ctx: Context, query: WorkQuery): Promise<Page<WorkItem>>;
  get(ctx: Context, id: Id): Promise<WorkItem>;
  timeline(ctx: Context, id: Id, query: Query): Promise<Page<DomainEvent>>;
  preview(ctx: Context, input: { kind: "create" | "update" | "comment"; id?: Id; input: Readonly<Record<string, unknown>> }): Promise<{ mayExecute: boolean; affectedAgentIds: Id[] }>;
  create(ctx: MutationContext, input: { title: string; description?: string; projectId?: Id; assignee?: WorkItem["assignee"] }): Promise<CommandReceipt<WorkItem>>;
  update(ctx: MutationContext, id: Id, input: { title?: string; nativeStatus?: string; assignee?: WorkItem["assignee"] }): Promise<CommandReceipt<WorkItem>>;
  comment(ctx: MutationContext, id: Id, input: { content: string; mentions: Id[] }): Promise<CommandReceipt<{ commentId: Id }>>;
}
export interface ProjectPort {
  list(ctx: Context, query: Query): Promise<Page<Project>>;
  get(ctx: Context, id: Id): Promise<Project>;
  resources(ctx: Context, id: Id): Promise<Page<Resource>>;
  create(ctx: MutationContext, input: { name: string; description?: string }): Promise<CommandReceipt<Project>>;
  update(ctx: MutationContext, id: Id, input: { name?: string; description?: string; nativeStatus?: string }): Promise<CommandReceipt<Project>>;
}
export interface ConversationPort {
  listDirect(ctx: Context, query: Query): Promise<Page<Conversation>>;
  createDirect(ctx: MutationContext, input: { agentId: Id; projectId?: Id; title?: string }): Promise<CommandReceipt<Conversation>>;
  messages(ctx: Context, id: Id, query: Query): Promise<Page<Message>>;
  send(ctx: MutationContext, id: Id, input: { content: string; attachmentIds: Id[] }): Promise<CommandReceipt<Message>>;
  markViewed(ctx: Context, id: Id, displayedThrough?: string): Promise<void>;
}
export interface AutomationPort {
  list(ctx: Context, query: Query): Promise<Page<Automation>>;
  runs(ctx: Context, id: Id, query: Query): Promise<Page<AutomationRun>>;
  create(ctx: MutationContext, input: Readonly<Record<string, unknown>>): Promise<CommandReceipt<Automation>>;
  update(ctx: MutationContext, id: Id, input: Readonly<Record<string, unknown>>): Promise<CommandReceipt<Automation>>;
  trigger(ctx: MutationContext, id: Id): Promise<CommandReceipt<AutomationRun>>;
}
export interface ExecutionPort {
  get(ctx: Context, id: Id): Promise<Execution>;
  messages(ctx: Context, id: Id, query: Query): Promise<Page<Message>>;
  cancel(ctx: MutationContext, id: Id): Promise<CommandReceipt<Execution>>;
}
export interface RuntimeReadPort { list(ctx: Context, query: Query): Promise<Page<Runtime>>; get(ctx: Context, id: Id): Promise<Runtime>; }
export interface ToolPort {
  list(ctx: Context, kind: Tool["kind"], query: Query): Promise<Page<Tool>>;
  get(ctx: Context, id: Id): Promise<Tool>;
  create(ctx: MutationContext, kind: Tool["kind"], input: Readonly<Record<string, unknown>>): Promise<CommandReceipt<Tool>>;
  bind(ctx: MutationContext, id: Id, agentId: Id): Promise<CommandReceipt<Tool>>;
}
export interface UsagePoint {
  date: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  authoritativeCost: { minorUnits: number; currency: string } | null;
  estimatedCost: { minorUnits: number; currency: string; pricingVersion: string } | null;
  unpricedTokens: number | null;
}
export interface UsagePort {
  query(ctx: Context, input: { from: string; to: string; timezone: string; groupBy: "day" | "agent" | "project" | "runtime" | "model"; cursor?: Cursor }): Promise<Page<UsagePoint>>;
}
export interface AttachmentPort {
  upload(ctx: MutationContext, input: { filename: string; contentType: string; bytes: number; stream: AsyncIterable<Uint8Array> }): Promise<Attachment>;
  download(ctx: Context, id: Id): Promise<{ filename: string; contentType: string; stream: AsyncIterable<Uint8Array> }>;
}
export interface EventPort {
  subscribe(ctx: Context, cursor?: Cursor): AsyncIterable<DomainEvent>;
}
export interface BackendAdapter {
  provider: ProviderKind;
  contractVersion: string;
  capabilities(ctx: Context): Promise<Capability[]>;
  auth: AuthPort;
  scopes: ScopePort;
  agents: AgentPort;
  teams: TeamPort;
  projects: ProjectPort;
  workItems: WorkItemPort;
  conversations: ConversationPort;
  automations: AutomationPort;
  executions: ExecutionPort;
  runtimes: RuntimeReadPort;
  tools: ToolPort;
  usage: UsagePort;
  attachments: AttachmentPort;
  events: EventPort;
}
