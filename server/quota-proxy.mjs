import { ProxyAgent, fetch } from "undici";

export function createQuotaProxy(env = process.env) {
  const url = env.APP_QUOTA_PROXY?.trim() || env.HTTPS_PROXY?.trim();
  if (!url) return;

  let dispatcher;
  try {
    const target = new URL(url);
    if (target.protocol !== "http:" && target.protocol !== "https:")
      throw new Error("Unsupported proxy protocol");
    dispatcher = new ProxyAgent(target);
  } catch {
    throw new Error("Quota proxy must be a valid HTTP or HTTPS proxy URL");
  }
  return {
    fetcher: (resource, init) => fetch(resource, { ...init, dispatcher }),
    close: () => dispatcher.destroy(),
  };
}
