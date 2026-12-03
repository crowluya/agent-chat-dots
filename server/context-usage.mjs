const count = (n) => Number.isSafeInteger(n) && n >= 0;
// Numeric provider measurements only: no prompt text, credentials, inferred
// model capacity, or cumulative token totals passed off as current context.
export function cleanContextUsage(value) {
  if (!value || !count(value.used_tokens) || !count(value.observed_at))
    return null;
  const optional = (name) =>
    value[name] == null ? null : count(value[name]) ? value[name] : null;
  const window = optional("window_tokens");
  return {
    used_tokens: value.used_tokens,
    window_tokens: window > 0 ? window : null,
    input_tokens: optional("input_tokens"),
    output_tokens: optional("output_tokens"),
    cache_read_tokens: optional("cache_read_tokens"),
    observed_at: value.observed_at,
  };
}
export function latestContextUsage(rows) {
  return (
    rows
      .map((r) => cleanContextUsage(r.input?.context_usage))
      .filter(Boolean)
      .sort((a, b) => b.observed_at - a.observed_at)[0] || null
  );
}
