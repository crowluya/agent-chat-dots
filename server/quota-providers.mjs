// Independent adapters informed by SID-771 / CodexBar v0.78.0.
// Account balances, subscription windows and local token usage stay separate.
export const PROVIDERS = ["glm", "deepseek", "codex", "devin", "antigravity"];
export const META = {
  glm: {
    name: "GLM Coding Plan",
    source: "智谱 / z.ai 监控接口",
    dashboardUrl: "https://bigmodel.cn/console/overview",
  },
  deepseek: {
    name: "DeepSeek",
    source: "官方余额接口",
    dashboardUrl: "https://platform.deepseek.com/usage",
  },
  codex: {
    name: "Codex",
    source: "ChatGPT 非公开用量接口",
    dashboardUrl: "https://chatgpt.com/codex/settings/usage",
  },
  antigravity: {
    name: "Google Antigravity",
    source: "Google Antigravity CLI /usage",
    dashboardUrl: "https://antigravity.google/docs/cli/commands/usage",
  },
  devin: {
    name: "Devin",
    source: "Devin CLI 账户用量接口",
    dashboardUrl: "https://app.devin.ai",
  },
};
export class QuotaError extends Error {
  constructor(code, retryAfterMs = 0) {
    super(code);
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}
const invalid = () => {
  throw new QuotaError("parseFailure");
};
export function number(value, allowNegative = false) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (value === "" || (typeof value === "string" && !value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) && (allowNegative || n >= 0) ? n : null;
}
const text = (v) =>
  typeof v === "string" && /^[\w .-]{1,60}$/.test(v) ? v : null;
function instant(value, multiplier = 1) {
  const n = number(value);
  if (n === null || n === 0) return null;
  const d = new Date(n * multiplier);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}
function kind(minutes) {
  return minutes === 300
    ? "session"
    : minutes === 10080
      ? "weekly"
      : minutes === 43200
        ? "monthly"
        : minutes === 1440
          ? "daily"
          : "other";
}
function label(minutes) {
  return (
    { 300: "5 小时窗口", 10080: "周窗口", 43200: "月窗口", 1440: "日窗口" }[
      minutes
    ] || (minutes ? `${minutes} 分钟窗口` : "额度窗口")
  );
}
export function parseGLM(root, now = Date.now()) {
  if (root?.success !== true || root?.code !== 200) {
    const code = String(root?.code || "");
    throw new QuotaError(
      /^(401|1000|1001|1002|1003|1004)$/.test(code)
        ? "unauthorized"
        : code === "429" || code === "1302"
          ? "rateLimited"
          : "apiFailure",
    );
  }
  if (!Array.isArray(root.data?.limits)) invalid();
  const windows = root.data.limits.flatMap((raw, index) => {
    if (!["TOKENS_LIMIT", "CREDIT_LIMIT", "TIME_LIMIT"].includes(raw?.type))
      return [];
    const monthlyMcp =
      raw.type === "TIME_LIMIT" && raw.unit === 5 && raw.number === 1;
    const duration = new Map([
      [1, 1440],
      [3, 60],
      [5, 1],
      [6, 10080],
    ]).get(raw.unit);
    const minutes = monthlyMcp
      ? 43200
      : duration && number(raw.number) > 0
        ? duration * raw.number
        : null;
    const limit = number(raw.usage),
      current = number(raw.currentValue),
      remaining = number(raw.remaining);
    // GLM's `usage` is the limit, NOT tokens consumed. Tool calls are counts;
    // Coding Plan percentages must never be relabelled as token consumption.
    const used =
      current ??
      (limit !== null && remaining !== null && remaining <= limit
        ? limit - remaining
        : null);
    const percent =
      number(raw.percentage) ??
      (limit > 0 && used !== null ? (used / limit) * 100 : null);
    const reset = instant(raw.nextResetTime);
    const plausible =
      minutes !== 300 || !reset || Date.parse(reset) <= now + 6 * 3600000;
    return [
      {
        id: `glm-${raw.type}-${raw.unit}-${raw.number}-${index}`,
        label:
          raw.type === "TIME_LIMIT"
            ? monthlyMcp
              ? "MCP 工具 · 月窗口"
              : `MCP 工具 · ${label(minutes)}`
            : label(minutes),
        kind: kind(minutes),
        windowMinutes: minutes,
        usedPercent: percent,
        usedAmount: used,
        limitAmount: limit,
        remainingAmount: remaining,
        unit:
          raw.type === "TIME_LIMIT"
            ? "calls"
            : raw.type === "CREDIT_LIMIT"
              ? "credits"
              : "quota",
        resetsAt: plausible ? reset : null,
      },
    ];
  });
  return {
    plan: text(root.data.level),
    windows,
    balances: [],
    credits: null,
    available: null,
  };
}
export function parseDeepSeek(root) {
  if (
    typeof root?.is_available !== "boolean" ||
    !Array.isArray(root.balance_infos) ||
    !root.balance_infos.length
  )
    invalid();
  const balances = root.balance_infos.map((b) => {
    const amount = number(b.total_balance, true);
    if (amount === null || !/^[A-Z]{3}$/.test(b.currency || "")) invalid();
    return {
      amount,
      currency: b.currency,
      paid: number(b.topped_up_balance),
      granted: number(b.granted_balance),
    };
  });
  return {
    plan: null,
    windows: [],
    balances,
    credits: null,
    available: root.is_available,
  };
}
export function parseCodex(root) {
  if (!root || typeof root !== "object" || !("rate_limit" in root)) invalid();
  const windows = [];
  const add = (rate, prefix, title = "") => {
    for (const field of ["primary_window", "secondary_window"]) {
      const raw = rate?.[field];
      if (!raw) continue;
      if (typeof raw !== "object" || Array.isArray(raw)) invalid();
      const seconds = number(raw.limit_window_seconds);
      const minutes = seconds > 0 ? seconds / 60 : null;
      windows.push({
        id: `${prefix}-${field}`,
        label: (title ? title + " · " : "") + label(minutes),
        kind: kind(minutes),
        windowMinutes: minutes,
        usedPercent: number(raw.used_percent),
        usedAmount: null,
        limitAmount: null,
        remainingAmount: null,
        unit: "quota",
        resetsAt: instant(raw.reset_at, 1000),
      });
    }
  };
  // A primary window can be weekly. Classify by duration, not field position.
  add(root.rate_limit, "codex");
  if (Array.isArray(root.additional_rate_limits)) {
    for (const [i, extra] of root.additional_rate_limits.entries())
      add(
        extra.rate_limit,
        `codex-extra-${i}`,
        text(extra.limit_name) || "额外额度",
      );
  }
  return {
    plan: text(root.plan_type),
    windows,
    balances: [],
    available: null,
    credits:
      root.credits &&
      (root.credits.has_credits === true || root.credits.unlimited === true)
        ? {
            amount: number(root.credits.balance),
            unlimited: root.credits.unlimited === true,
          }
        : null,
  };
}
export function parseCodexResetCards(root) {
  // The explicit counter is authoritative; an empty/missing response is not 0.
  if (
    !Number.isSafeInteger(root?.available_count) ||
    root.available_count < 0 ||
    !Array.isArray(root.credits)
  )
    invalid();
  const date = (value) => {
    if (typeof value !== "string" || !/(Z|[+-]\d\d:\d\d)$/.test(value))
      return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  };
  const statuses = ["available", "redeeming", "redeemed", "expired", "revoked"];
  const cards = root.credits.map((card, index) => {
    if (!card || typeof card !== "object" || Array.isArray(card)) invalid();
    return {
      // Redemption IDs never leave the server. This is a read-only list.
      id: `reset-card-${index}`,
      type:
        card.reset_type === "codex_rate_limits"
          ? "codex_rate_limits"
          : "unknown",
      status: statuses.includes(card.status) ? card.status : "unknown",
      grantedAt: date(card.granted_at),
      expiresAt: date(card.expires_at),
      redeemStartedAt: date(card.redeem_started_at),
      redeemedAt: date(card.redeemed_at),
    };
  });
  return {
    plan: null,
    windows: [],
    balances: [],
    credits: null,
    available: null,
    resetCardData: { availableCount: root.available_count, cards },
  };
}
export function parseDevin(root) {
  const status = root?.userStatus?.planStatus;
  if (!status || typeof status !== "object" || Array.isArray(status)) invalid();
  const info = status.planInfo || {};
  const windows = [];
  for (const [period, minutes] of [
    ["daily", 1440],
    ["weekly", 10080],
  ]) {
    if (period === "daily" && info.hideDailyQuota === true) continue;
    const key = period + "QuotaRemainingPercent";
    const raw = status[key];
    const reset = instant(status[period + "QuotaResetAtUnix"], 1000);
    // Connect's proto3 JSON omits a zero scalar. A reset identifies the
    // window even when its remaining percentage is omitted (exhausted).
    const remaining = raw === undefined && reset ? 0 : number(raw);
    if (raw !== undefined && (remaining === null || remaining > 100)) invalid();
    if (remaining === null) continue;
    windows.push({
      id: "devin-" + period,
      label: label(minutes),
      kind: period === "daily" ? "daily" : "weekly",
      windowMinutes: minutes,
      usedPercent: 100 - remaining,
      usedAmount: null,
      limitAmount: null,
      remainingAmount: null,
      unit: "quota",
      resetsAt: reset,
    });
  }
  const micros = number(status.overageBalanceMicros);
  if (status.overageBalanceMicros !== undefined && micros === null) invalid();
  return {
    plan: text(info.planName),
    windows,
    balances:
      micros === null
        ? []
        : [
            {
              amount: micros / 1_000_000,
              currency: "USD",
              paid: null,
              granted: null,
            },
          ],
    credits: null,
    available: null,
  };
}

export async function fetchQuota(
  provider,
  credential,
  { fetcher = fetch, now = Date.now(), timeoutMs = 10000 } = {},
) {
  const urls = {
    glm: `https://${credential.region === "global" ? "api.z.ai" : "open.bigmodel.cn"}/api/monitor/usage/quota/limit`,
    deepseek: "https://api.deepseek.com/user/balance",
    codex: "https://chatgpt.com/backend-api/wham/usage",
    "codex-reset":
      "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits",
    devin:
      "https://server.codeium.com/exa.seat_management_pb.SeatManagementService/GetUserStatus",
  };
  let response;
  try {
    response = await fetcher(urls[provider], {
      method: provider === "devin" ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Accept: "application/json",
        ...(provider === "devin"
          ? {
              "Content-Type": "application/json",
              "Connect-Protocol-Version": "1",
            }
          : { Authorization: `Bearer ${credential.token}` }),
        ...(["codex", "codex-reset"].includes(provider) && credential.accountId
          ? { "ChatGPT-Account-Id": credential.accountId }
          : {}),
        ...(provider === "codex-reset"
          ? { "OpenAI-Beta": "codex-1", originator: "Codex Desktop" }
          : {}),
      },
      ...(provider === "devin"
        ? {
            body: JSON.stringify({
              metadata: {
                apiKey: credential.token,
                ideName: "agent-chat-sol",
                ideVersion: "0.1.0",
                extensionName: "agent-chat-sol",
                extensionVersion: "0.1.0",
                locale: "en",
              },
            }),
          }
        : {}),
    });
  } catch {
    throw new QuotaError("networkFailure");
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401) throw new QuotaError("unauthorized");
    if (response.status === 403) throw new QuotaError("permissionDenied");
    if (response.status === 429) {
      const retry = response.headers.get("retry-after");
      const ms =
        retry && /^\d+$/.test(retry)
          ? Number(retry) * 1000
          : Date.parse(retry) - now;
      throw new QuotaError(
        "rateLimited",
        Number.isFinite(ms) ? Math.min(3600000, Math.max(30000, ms)) : 60000,
      );
    }
    throw new QuotaError("providerUnavailable");
  }
  // Bound streaming bodies as well as Content-Length. Never log raw responses.
  let root;
  try {
    let bytes = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 1024 * 1024) invalid();
      chunks.push(chunk);
    }
    root = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new QuotaError("parseFailure");
  }
  return provider === "devin"
    ? parseDevin(root)
    : provider === "glm"
      ? parseGLM(root, now)
      : provider === "deepseek"
        ? parseDeepSeek(root)
        : provider === "codex-reset"
          ? parseCodexResetCards(root)
          : parseCodex(root);
}
