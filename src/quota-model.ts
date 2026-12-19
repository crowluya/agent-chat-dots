import { getLocale } from "./i18n.ts";
import { t as translate } from "./i18n.ts";
export interface QuotaWindow {
  id: string;
  label: string;
  kind: "session" | "weekly" | "monthly" | "daily" | "other";
  windowMinutes: number | null;
  usedPercent: number | null;
  usedAmount: number | null;
  limitAmount: number | null;
  remainingAmount: number | null;
  unit: "calls" | "credits" | "quota";
  resetsAt: string | null;
}
export interface ProviderQuota {
  provider: "glm" | "deepseek" | "codex" | "devin" | "antigravity";
  name: string;
  source: string;
  dashboardUrl: string;
  plan: string | null;
  state:
    | "ok"
    | "stale"
    | "unconfigured"
    | "unauthorized"
    | "rateLimited"
    | "unsupported"
    | "error";
  windows: QuotaWindow[];
  balances: {
    amount: number;
    currency: string;
    paid: number | null;
    granted: number | null;
  }[];
  credits: { amount: number | null; unlimited: boolean } | null;
  resetCards: CodexResetCards | null;
  available: boolean | null;
  fetchedAt: string | null;
  attemptedAt: string | null;
  nextRefreshAt: string | null;
  isStale: boolean;
  errorCode: string | null;
  message: string | null;
}
export interface CodexResetCard {
  id: string;
  type: "codex_rate_limits" | "unknown";
  status:
    "available" | "redeeming" | "redeemed" | "expired" | "revoked" | "unknown";
  grantedAt: string | null;
  expiresAt: string | null;
  redeemStartedAt: string | null;
  redeemedAt: string | null;
}
export interface CodexResetCards {
  availableCount: number | null;
  cards: CodexResetCard[];
  state: ProviderQuota["state"];
  isStale: boolean;
  fetchedAt: string | null;
  attemptedAt: string | null;
  nextRefreshAt: string | null;
  errorCode: string | null;
  message: string | null;
}
export function resetCardStatus(card: CodexResetCard, now: number): string {
  if (
    card.status === "available" &&
    card.expiresAt &&
    Date.parse(card.expiresAt) <= now
  )
    return translate("已到期");
  return {
    available: translate("可用"),
    redeeming: translate("重置处理中"),
    redeemed: translate("已使用"),
    expired: translate("已到期"),
    revoked: translate("已撤销"),
    unknown: translate("未知状态"),
  }[card.status];
}
export interface QuotaResponse {
  providers: ProviderQuota[];
}

// Provider contracts keep usedPercent; only presentation changes to remaining.
export function remainingPercent(used: number | null): number | null {
  return used !== null && Number.isFinite(used)
    ? Math.max(0, Math.min(100, 100 - used))
    : null;
}

export function resetCountdown(instant: string | null, now: number): string {
  if (!instant || !Number.isFinite(Date.parse(instant)))
    return translate("未返回重置时间");
  const diff = Date.parse(instant) - now;
  if (diff <= 0) return translate("已到重置时间，等待同步");
  const minutes = Math.ceil(diff / 60000);
  const days = Math.floor(minutes / 1440),
    hours = Math.floor(minutes / 60) % 24;
  return days
    ? translate("{0} 天 {1} 小时后重置", [days, hours])
    : hours
      ? translate("{0} 小时 {1} 分后重置", [hours, minutes % 60])
      : translate("{0} 分后重置", [minutes]);
}
export function needsAttention(p: ProviderQuota) {
  return Boolean(
    !["ok", "unconfigured"].includes(p.state) ||
    (p.resetCards && !["ok", "unconfigured"].includes(p.resetCards.state)) ||
    p.available === false ||
    p.windows.some((w) => w.usedPercent !== null && w.usedPercent >= 80) ||
    p.balances.some((b) => b.amount <= 0),
  );
}
export function quotaSummary(providers: ProviderQuota[], now: number) {
  const ready = providers.filter(
    (p) => p.state === "ok" && (!p.resetCards || p.resetCards.state === "ok"),
  ).length;
  const soon = providers
    .flatMap((p) => p.windows)
    .filter(
      (w) =>
        w.resetsAt &&
        Date.parse(w.resetsAt) > now &&
        Date.parse(w.resetsAt) - now <= 3 * 86400000,
    ).length;
  const attention = providers.filter(needsAttention).length;
  return { ready, soon, attention };
}

// Absolute timestamps remain UTC on the wire; each client formats locally.
export function quotaDate(instant: string | null, includeYear = false): string {
  if (!instant || !Number.isFinite(Date.parse(instant)))
    return translate("尚未同步");
  return new Intl.DateTimeFormat(getLocale(), {
    year: includeYear ? "numeric" : undefined,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(instant));
}
