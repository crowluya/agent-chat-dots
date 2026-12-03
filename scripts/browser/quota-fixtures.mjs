// Synthetic display data only. Never reads provider accounts or credentials.
export function quotaFixture(mode = "ready") {
  const now = Date.now(),
    at = (hours) => new Date(now + hours * 3600000).toISOString();
  const base = {
    source: "服务商用量接口",
    plan: null,
    state: "ok",
    windows: [],
    balances: [],
    credits: null,
    resetCards: null,
    available: true,
    fetchedAt: at(0),
    attemptedAt: at(0),
    nextRefreshAt: at(1),
    isStale: false,
    errorCode: null,
    message: null,
  };
  const window = (id, label, usedPercent, hours) => ({
    id,
    label,
    kind: hours > 24 ? "weekly" : "session",
    windowMinutes: null,
    usedPercent,
    usedAmount: null,
    limitAmount: null,
    remainingAmount: null,
    unit: "quota",
    resetsAt: at(hours),
  });
  const providers = [
    {
      ...base,
      provider: "glm",
      name: "GLM Coding Plan",
      plan: "Pro",
      dashboardUrl: "https://open.bigmodel.cn/",
      windows: [
        window("glm-5h", "5 小时额度", 87.5, 2),
        {
          ...window("glm-tools", "月度工具调用", 32, 120),
          usedAmount: 320,
          limitAmount: 1000,
          remainingAmount: 680,
          unit: "calls",
        },
      ],
    },
    {
      ...base,
      provider: "deepseek",
      name: "DeepSeek",
      dashboardUrl: "https://platform.deepseek.com/",
      balances: [{ currency: "CNY", amount: 128.5, paid: 100, granted: 28.5 }],
    },
    {
      ...base,
      provider: "codex",
      name: "Codex",
      plan: "Plus",
      dashboardUrl: "https://chatgpt.com/codex/settings/usage",
      windows: [
        window("codex-5h", "5 小时额度", 26, 3),
        window("codex-week", "每周额度", 62, 48),
      ],
      credits: { amount: 0, unlimited: false },
      resetCards: {
        availableCount: 2,
        state: "ok",
        isStale: false,
        fetchedAt: at(0),
        attemptedAt: at(0),
        nextRefreshAt: at(1),
        errorCode: null,
        message: null,
        cards: [
          {
            id: "synthetic-card",
            type: "codex_rate_limits",
            status: "available",
            expiresAt: at(72),
            grantedAt: at(-24),
            redeemedAt: null,
            redeemStartedAt: null,
          },
        ],
      },
    },
  ];
  if (mode === "unconfigured")
    for (const p of providers)
      Object.assign(p, {
        state: "unconfigured",
        windows: [],
        balances: [],
        credits: null,
        resetCards: null,
        fetchedAt: null,
        message: "尚未关联该服务商账户。",
      });
  if (mode === "mixed") {
    Object.assign(providers[0], {
      state: "rateLimited",
      isStale: true,
      message: "服务商请求频繁，请稍后再试。",
    });
    Object.assign(providers[1], {
      state: "unauthorized",
      balances: [],
      available: null,
      message: "账户授权已过期，请重新登录服务商账户。",
    });
    Object.assign(providers[2], {
      state: "unsupported",
      windows: [],
      credits: null,
      resetCards: null,
      message: "当前账户未返回额度窗口。",
    });
  }
  if (mode === "long") {
    providers[0].plan = "Enterprise-Coding-Plan-2026-Annual-Subscription";
    providers[0].windows[1].usedAmount = 123456789;
    providers[0].windows[1].limitAmount = 987654321;
    providers[1].balances[0].amount = 123456789.12;
  }
  if (mode === "unknown") {
    providers[0].windows[0].usedPercent = null;
    providers[1].balances[0] = {
      currency: "CNY",
      amount: 0,
      paid: null,
      granted: 0,
    };
    providers[2].resetCards.availableCount = null;
  }
  return { providers };
}
