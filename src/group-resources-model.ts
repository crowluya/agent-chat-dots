export type CredentialReference = {
  label: string;
  file_path: string;
  runtime_id: string;
  env_vars: string[];
  issue_id: string;
};
export type GroupResources = {
  repository?: {
    url: string;
    branch: string;
    local_path: string;
    runtime_id: string;
  };
  artifacts?: {
    local_path: string;
    runtime_id: string;
    public_base_url: string;
  };
  credentials: CredentialReference[];
  issues: { id: string; purpose: string }[];
};
export type ResourceBinding = {
  project_id: string;
  daemon_id: string;
  local_resource_id: string;
  repository_resource_id: string;
  fingerprint: string;
  verified_at: string;
};
