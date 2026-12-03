import { t as translate } from "./i18n.ts";
export type ContextUsage = {
  used_tokens: number;
  window_tokens: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  observed_at: number;
};
export type AgentUsageRow = {
  agent_id: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
};
export function contextPresentation(value: ContextUsage | null) {
  const valid = (n: unknown): n is number =>
    Number.isSafeInteger(n) && Number(n) >= 0;
  if (!value || !valid(value.used_tokens) || !valid(value.observed_at))
    return { percent: null, parts: [] };
  const used = value.used_tokens,
    window =
      valid(value.window_tokens) && value.window_tokens > 0
        ? value.window_tokens
        : null;
  const input = valid(value.input_tokens) ? value.input_tokens : null;
  const output = valid(value.output_tokens) ? value.output_tokens : null;
  const cache =
    valid(value.cache_read_tokens) && input !== null
      ? Math.min(value.cache_read_tokens, input)
      : null;
  const parts =
    input === null || output === null
      ? [
          {
            label: translate("已用上下文（未拆分）"),
            tokens: used,
            color: "#6263e9",
          },
        ]
      : [
          ...(cache === null
            ? [
                {
                  label: translate("输入（缓存未拆分）"),
                  tokens: input,
                  color: "#6263e9",
                },
              ]
            : [
                {
                  label: translate("输入（不含缓存读取）"),
                  tokens: input - cache,
                  color: "#6263e9",
                },
                {
                  label: translate("缓存读取"),
                  tokens: cache,
                  color: "#14a882",
                },
              ]),
          { label: translate("输出"), tokens: output, color: "#df9205" },
          {
            label: translate("其他已用上下文"),
            tokens: Math.max(0, used - input - output),
            color: "#ab6cdd",
          },
        ];
  // Inconsistent telemetry must not invent a breakdown or overfill the bar.
  const consistent =
    input === null || output === null || input + output <= used;
  return {
    percent: window ? (used / window) * 100 : null,
    parts: consistent
      ? parts.map((p) => ({
          ...p,
          ratio: p.tokens / Math.max(window || used, used, 1),
        }))
      : [],
  };
}
