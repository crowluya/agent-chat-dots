import { createHash } from "node:crypto";

export const isOrcaGroupExecutionTitle = (title) =>
  /^群执行 · [0-9a-f]{8} · [0-9a-f]{8} · [0-9a-f]{12}$/i.test(title || "");

export function orcaGroupExecutionTitle(groupId, botId) {
  const suffix = createHash("sha256")
    .update(`${groupId}:${botId}`)
    .digest("hex")
    .slice(0, 12);
  return `群执行 · ${groupId.slice(0, 8)} · ${botId.slice(0, 8)} · ${suffix}`;
}
