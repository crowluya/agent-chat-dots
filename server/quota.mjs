import { createHash } from "node:crypto";
import { PROVIDERS, META, fetchQuota, QuotaError } from "./quota-providers.mjs";
import { localQuotaCredentials } from "./quota-credentials.mjs";

import { fetchAntigravityQuota } from "./antigravity-quota.mjs";

const MESSAGES = {
  antigravityLoginRequired:
    "请在运行主机的 Antigravity CLI 登录已关联的 Google 账号，再刷新。",
  antigravityCliUnavailable:
    "运行主机的 Antigravity CLI 不可用，请检查安装路径。",
  antigravityQuotaUnavailable:
    "Google 未返回此账户的额度窗口，请在 Antigravity CLI 核对。",
  unauthorized: "账户授权已失效，请在原客户端重新登录或更新密钥。",
  permissionDenied: "当前凭据没有用量查询权限。",
  rateLimited: "服务商暂时限流，将在冷却后重试。",
  providerUnavailable: "服务商暂时不可用，请稍后重试。",
  networkFailure: "无法连接服务商，请检查网络后重试。",
  parseFailure: "服务商响应格式已变化，暂时无法读取。",
  apiFailure: "服务商未返回有效用量，请前往官网核对。",
  credentialUnreadable: "本机账户配置无法读取，请联系管理员检查。",
};
export class QuotaService {
  constructor({
    credentials = localQuotaCredentials(),
    fetcher = fetch,
    clock = Date.now,
    timeoutMs,
  } = {}) {
    this.credentials = credentials;
    this.fetcher = fetcher;
    this.clock = clock;
    this.timeoutMs = timeoutMs ?? 10000;
    this.antigravityTimeoutMs = timeoutMs ?? 20000;
    this.entries = new Map();
  }
  async snapshots(user, workspace, { refresh = false } = {}) {
    return {
      providers: await Promise.all(
        PROVIDERS.map(async (provider) => {
          if (provider !== "codex")
            return this.snapshot(provider, user, workspace, refresh);
          // Separate cache/backoff/freshness: either query can fail without
          // hiding the other, and successful card data is never labelled stale
          // merely because the usage endpoint failed (or vice versa).
          const credentialRead = Promise.resolve().then(() =>
            this.credentials("codex", user, workspace),
          );
          const [usage, resets] = await Promise.all([
            this.snapshot("codex", user, workspace, refresh, credentialRead),
            this.snapshot(
              "codex-reset",
              user,
              workspace,
              refresh,
              credentialRead,
            ),
          ]);
          return {
            ...usage,
            resetCards: {
              availableCount: resets.resetCardData?.availableCount ?? null,
              cards: resets.resetCardData?.cards ?? [],
              state: resets.state,
              isStale: resets.isStale,
              fetchedAt: resets.fetchedAt,
              attemptedAt: resets.attemptedAt,
              nextRefreshAt: resets.nextRefreshAt,
              errorCode: resets.errorCode,
              message: resets.message,
            },
          };
        }),
      ),
    };
  }
  async snapshot(provider, user, workspace, refresh, credentialRead) {
    const accountProvider = provider === "codex-reset" ? "codex" : provider;
    const empty = {
      provider,
      ...META[accountProvider],
      plan: null,
      windows: [],
      balances: [],
      credits: null,
      resetCards: null,
      available: null,
      fetchedAt: null,
      attemptedAt: null,
      nextRefreshAt: null,
      isStale: false,
      errorCode: null,
      message: null,
    };
    const scopeKey = JSON.stringify([user, workspace, provider]);
    const now = this.clock();
    let credential;
    try {
      credential = await (credentialRead ||
        this.credentials(accountProvider, user, workspace));
    } catch (e) {
      this.entries.delete(scopeKey);
      return {
        ...empty,
        state: e.code === "unauthorized" ? "unauthorized" : "error",
        attemptedAt: new Date(now).toISOString(),
        errorCode: e.code in MESSAGES ? e.code : "credentialUnreadable",
        message: MESSAGES[e.code] || MESSAGES.credentialUnreadable,
      };
    }
    if (
      !(provider === "antigravity" ? credential?.executable : credential?.token)
    ) {
      this.entries.delete(scopeKey);
      return {
        ...empty,
        state: "unconfigured",
        message:
          provider === "antigravity"
            ? "尚未关联运行主机上的 Google Antigravity 账号。"
            : "尚未关联此账户，请联系管理员配置。",
      };
    }
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(credential))
      .digest("hex");
    let entry = this.entries.get(scopeKey);
    if (!entry || entry.fingerprint !== fingerprint) {
      entry = {
        fingerprint,
        value: null,
        good: null,
        at: 0,
        next: 0,
        failures: 0,
        inFlight: null,
      };
      this.entries.set(scopeKey, entry);
    }
    if (entry.inFlight) return entry.inFlight;
    // Manual refresh bypasses the normal cache but never provider backoff or
    // a 30-second per-account minimum; multiple sessions share in-flight work.
    if (
      entry.value &&
      now < entry.next &&
      (!refresh || entry.failures || now - entry.at < 30000)
    )
      return entry.value;
    entry.inFlight = (async () => {
      try {
        const data =
          provider === "antigravity"
            ? await fetchAntigravityQuota(credential, this.antigravityTimeoutMs)
            : await fetchQuota(provider, credential, {
                fetcher: this.fetcher,
                now,
                timeoutMs: this.timeoutMs,
              });
        const completed = this.clock();
        const boundaries = [
          ...data.windows.map((w) => w.resetsAt),
          ...(data.resetCardData?.cards.map((c) => c.expiresAt) || []),
        ]
          .map((date) => Date.parse(date) + 30000)
          .filter((t) => t > completed);
        entry.next = Math.max(
          completed + 30000,
          Math.min(completed + 300000, ...boundaries),
        );
        entry.at = completed;
        entry.failures = 0;
        entry.good = {
          ...empty,
          ...data,
          state:
            !["deepseek", "codex-reset"].includes(provider) &&
            !data.balances.length &&
            !data.windows.length
              ? "unsupported"
              : "ok",
          fetchedAt: new Date(completed).toISOString(),
          attemptedAt: new Date(completed).toISOString(),
          nextRefreshAt: new Date(entry.next).toISOString(),
          message:
            !["deepseek", "codex-reset"].includes(provider) &&
            !data.balances.length &&
            !data.windows.length
              ? "服务商未返回额度窗口，请前往官网查看。"
              : null,
        };
        entry.value = entry.good;
      } catch (e) {
        const code =
          e instanceof QuotaError && e.code in MESSAGES
            ? e.code
            : "networkFailure";
        entry.failures++;
        entry.at = this.clock();
        entry.next =
          entry.at +
          Math.max(
            e.retryAfterMs || 0,
            Math.min(300000, 30000 * 2 ** Math.min(entry.failures - 1, 4)),
          );
        // Revoked credentials cannot revive old account data.
        const needsLogin = [
          "unauthorized",
          "permissionDenied",
          "antigravityLoginRequired",
        ].includes(code);
        // The CLI's report has no account ID to verify after a failed refresh.
        if (needsLogin || provider === "antigravity") entry.good = null;
        entry.value = {
          ...(entry.good || empty),
          state: entry.good
            ? "stale"
            : code === "rateLimited"
              ? "rateLimited"
              : needsLogin
                ? "unauthorized"
                : code === "antigravityQuotaUnavailable"
                  ? "unsupported"
                  : "error",
          isStale: !!entry.good,
          attemptedAt: new Date(entry.at).toISOString(),
          nextRefreshAt: new Date(entry.next).toISOString(),
          errorCode: code,
          message: MESSAGES[code],
        };
      }
      return entry.value;
    })().finally(() => {
      entry.inFlight = null;
    });
    return entry.inFlight;
  }
}
