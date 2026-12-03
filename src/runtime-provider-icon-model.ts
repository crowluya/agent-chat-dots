// Vendored brand artwork: @lobehub/icons-static-svg 1.102.0 (MIT).
// Use provider IDs, never editable runtime display names or substring guessing.
const providers: Record<string, string> = {
  antigravity: "antigravity-color",
  claude: "claude-color",
  codex: "openai",
  opencode: "opencode",
  devin: "devin-color",
  hermes: "hermesagent",
  kimi: "kimi-color",
  dsh: "deepseek-color",
  deepseek: "deepseek-color",
  cursor: "cursor",
  gemini: "gemini-color",
  qwen: "qwen-color",
  qwenpaw: "qwen-color",
  grok: "grok",
  copilot: "githubcopilot",
  kiro: "kiro-color",
  qoder: "qoder-color",
  qoderclicn: "qoder-color",
  traecli: "trae-color",
  trae: "trae-color",
  codebuddy: "codebuddy-color",
  pi: "pi",
  omp: "pi",
  openclaw: "openclaw-color",
};
export function runtimeProviderIcon(provider: string): string | null {
  const key = provider.trim().toLowerCase();
  return Object.hasOwn(providers, key)
    ? `/provider-icons/${providers[key]}.svg`
    : null;
}
