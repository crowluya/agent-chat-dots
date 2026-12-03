import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runtimeProviderIcon } from "../src/runtime-provider-icon-model.ts";
test("runtime provider IDs resolve to local inert brand artwork; unknown names and prototype keys fall back", () => {
  for (const provider of [
    "claude",
    "codex",
    "opencode",
    "devin",
    "hermes",
    "kimi",
    "dsh",
    "cursor",
    "gemini",
    "qwen",
    "grok",
    "copilot",
    "kiro",
    "qoder",
    "qoderclicn",
    "traecli",
    "codebuddy",
    "pi",
    "omp",
    "openclaw",
    "antigravity",
  ]) {
    const url = runtimeProviderIcon(provider);
    assert.ok(url);
    const svg = readFileSync(
      new URL("../public" + url, import.meta.url),
      "utf8",
    );
    assert.match(svg, /<svg\b/);
    assert.doesNotMatch(
      svg,
      /<script\b|<foreignObject\b|\bonload\s*=|(?:href|src)=["']https?:/i,
    );
  }
  assert.equal(runtimeProviderIcon(" CODEX "), runtimeProviderIcon("codex"));
  for (const value of [
    "unknown",
    "constructor",
    "__proto__",
    "my-codex-computer",
    "https://example.com/icon.svg",
    "",
  ])
    assert.equal(runtimeProviderIcon(value), null);
});
