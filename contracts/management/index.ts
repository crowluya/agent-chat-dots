// Application contracts. Native provider DTOs and credentials stay on the server.
export type Identity = {
  connectionId: string;
  principalId: string;
  generation: string;
};
export type Context = Identity & { scopeId: string };
export type ResourceRef = {
  connectionId: string;
  scopeId: string;
  kind: string;
  id: string;
};
export type Capability = {
  available: boolean;
  reason?: string;
  state?: "supported" | "unsupported" | "unverified";
};
export type Capabilities = Record<string, Capability>;
export type Scope = { id: string; name: string; slug: string };
export type Assignee = { kind: string; id: string; name?: string };
export type AgentProfile = {
  ref: ResourceRef;
  id: string;
  name: string;
  description: string;
  instructions: string | null;
  instructionsReadReason?: string;
  instructionsVersion?: string;
  instructionsEditable?: boolean;
  status: string;
  archivedAt: string | null;
  ownerId: string | null;
  avatarUrl: string | null;
};
export type AgentProfileInput = {
  name: string;
  description: string;
  instructions?: string;
  instructionsVersion?: string;
};
export type Project = {
  ref: ResourceRef;
  id: string;
  title: string;
  description: string;
  status: string;
  priority: string | null;
  issueCount: number | null;
  doneCount: number | null;
  resourceCount: number | null;
  updatedAt: string;
};
// Provider-specific creation fields are declared by a validated form contract.
// They are never copied into an Agent profile or forwarded without validation.
export type CreationField = {
  key: string;
  label: string;
  type: "text" | "number" | "select";
  required?: boolean;
  defaultValue: string | number;
  options?: Option[];
  min?: number;
  max?: number;
};
export type AgentCreationForm = { id: string; fields: CreationField[] };
export type CreationConfiguration = {
  formId: string;
  values: Record<string, string | number>;
};
export type Bootstrap = {
  context: Context;
  capabilities: Capabilities;
  agents: AgentProfile[];
  projects: Project[];
};
export type ResourceChange = {
  type: "resource.changed";
  context: Context;
  resource: { kind: string; id: string | null };
};
export type Option = { value: string; label: string };
export type IssueOptions = {
  statuses: Option[];
  priorities: Option[];
  assignees: Assignee[];
  defaults: { status: string; priority: string };
};
export type Attachment = {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
};
export type Issue = {
  ref: ResourceRef;
  id: string;
  identifier?: string;
  title: string;
  description: string;
  status: string;
  priority: string;
  assignee: Assignee | null;
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
  attachments?: Attachment[];
};
export type Comment = {
  ref: ResourceRef;
  id: string;
  author: Assignee;
  content: string;
  createdAt: string;
  attachments?: Attachment[];
};
export type Page<T> = {
  items: T[];
  nextCursor: string | null;
  total: number | null;
  coverage: "complete" | "partial";
  warning?: string;
};
export type IssueQuery = {
  search?: string;
  status?: string;
  assignee?: "human" | "agent";
  projectId?: string;
  cursor?: string;
};
export type Intent = "management_only" | "allow_execution";
export type IssuePatch = {
  status?: string;
  priority?: string;
  assignee?: Assignee | null;
};
export type IssueCreate = {
  intent?: Intent;
  title: string;
  description: string;
  projectId: string | null;
};
export type Outcome = "committed" | "not_submitted" | "unknown";
export type WriteResult<T> = {
  outcome: "committed";
  execution: "not_requested" | "unverified";
  value: T;
};
export type ManagementSession = {
  identity: Identity;
  legacyStorageConnectionId?: string | null;
  scopes: Scope[];
  capabilities: Capabilities;
};

export type LoginOptions = {
  title: string;
  tokenLabel: string;
  tokenPlaceholder: string;
  tokenHelp: string;
  emailCode: boolean;
};
