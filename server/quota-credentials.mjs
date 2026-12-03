import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { QuotaError } from "./quota-providers.mjs";

async function readJSON(file) {
  try {
    const raw = await readFile(file, "utf8");
    if (raw.length > 1024 * 1024) throw new Error();
    return JSON.parse(raw);
  } catch (e) {
    if (e.code === "ENOENT") return {};
    throw new QuotaError("credentialUnreadable");
  }
}
function secret(value, env) {
  if (typeof value !== "string") return null;
  const reference = value.match(/^\{env:([A-Z_][A-Z_0-9]*)\}$/);
  const token = reference ? env[reference[1]] : value;
  if (!token || typeof token !== "string") return null;
  if (/\s|[{}]/.test(token) || token.length > 16384)
    throw new QuotaError("credentialUnreadable");
  return token;
}
// Local files are opt-in, read-only references. No key copying, token refresh,
// browser-cookie import, arbitrary client paths or credentials endpoints.
export function localQuotaCredentials({
  env = process.env,
  home = os.homedir(),
} = {}) {
  const owner = env.APP_QUOTA_USER_ID;
  const workspaces = (env.APP_QUOTA_WORKSPACE_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return async (provider, user, workspace) => {
    // Bind by stable user ID, never by a caller-supplied email/account label.
    if (
      !owner ||
      !workspaces.length ||
      user !== owner ||
      !workspaces.includes(workspace)
    )
      return null;
    if (provider === "antigravity") {
      const executable = env.APP_QUOTA_ANTIGRAVITY_BIN;
      const profile = env.APP_QUOTA_ANTIGRAVITY_HOME;
      if (!executable || !profile) return null;
      if (!path.isAbsolute(executable) || !path.isAbsolute(profile))
        throw new QuotaError("credentialUnreadable");
      return { executable, home: profile };
    }
    if (provider === "devin") {
      let raw;
      try {
        raw = await readFile(
          env.APP_QUOTA_DEVIN_CREDENTIALS_FILE ||
            path.join(
              env.XDG_DATA_HOME || path.join(home, ".local/share"),
              "devin/credentials.toml",
            ),
          "utf8",
        );
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw new QuotaError("credentialUnreadable");
      }
      if (Buffer.byteLength(raw) > 1024 * 1024)
        throw new QuotaError("credentialUnreadable");
      const fields = {};
      // Only the CLI's top-level quoted credential fields are accepted. Fail
      // closed on duplicates, unsupported syntax or custom server origins.
      for (const line of raw.split(/\r?\n/)) {
        if (/^\s*\[/.test(line)) break;
        const key = line.match(
          /^\s*(windsurf_api_key|api_server_url)\s*=/,
        )?.[1];
        if (!key) continue;
        if (Object.hasOwn(fields, key))
          throw new QuotaError("credentialUnreadable");
        const literal = line.replace(/^\s*\w+\s*=\s*/, "");
        const match = literal.match(/^("(?:[^"\\]|\\.)*"|'[^']*')\s*(?:#.*)?$/);
        if (!match) throw new QuotaError("credentialUnreadable");
        try {
          fields[key] =
            match[1][0] === '"' ? JSON.parse(match[1]) : match[1].slice(1, -1);
        } catch {
          throw new QuotaError("credentialUnreadable");
        }
      }
      const server = fields.api_server_url || "https://server.codeium.com";
      if (
        server !== "https://server.codeium.com" &&
        server !== "https://server.codeium.com/"
      )
        throw new QuotaError("credentialUnreadable");
      const token = secret(fields.windsurf_api_key, {});
      return token ? { token } : null;
    }
    if (provider === "codex") {
      const auth = await readJSON(
        env.APP_QUOTA_CODEX_AUTH_FILE ||
          path.join(env.CODEX_HOME || path.join(home, ".codex"), "auth.json"),
      );
      const token = secret(auth.tokens?.access_token, env);
      if (!token) return null; // An OpenAI API key is not a Codex subscription.
      try {
        const payload = JSON.parse(
          Buffer.from(token.split(".")[1], "base64url").toString(),
        );
        if (Number.isFinite(payload.exp) && payload.exp * 1000 <= Date.now())
          throw new QuotaError("unauthorized");
      } catch (e) {
        if (e instanceof QuotaError) throw e;
      }
      const accountId = secret(auth.tokens?.account_id, env);
      return { token, accountId };
    }
    const envToken =
      provider === "glm"
        ? env.GLM_API_KEY ||
          env.ZHIPU_API_KEY ||
          env.BIGMODEL_API_KEY ||
          env.Z_AI_API_KEY
        : env.DEEPSEEK_API_KEY;
    const configuredRegion = env.APP_QUOTA_GLM_REGION;
    if (
      provider === "glm" &&
      configuredRegion &&
      !["cn", "global"].includes(configuredRegion)
    )
      throw new QuotaError("credentialUnreadable");
    if (envToken)
      return {
        token: secret(envToken, env),
        region:
          configuredRegion ||
          (env.Z_AI_API_KEY &&
          !env.GLM_API_KEY &&
          !env.ZHIPU_API_KEY &&
          !env.BIGMODEL_API_KEY
            ? "global"
            : "cn"),
      };
    const config = await readJSON(
      env.APP_QUOTA_OPENCODE_CONFIG ||
        path.join(home, ".config/opencode/opencode.json"),
    );
    const options = config.provider?.[provider]?.options;
    if (!options?.apiKey) return null;
    let host;
    try {
      host = new URL(options.baseURL).hostname;
    } catch {
      throw new QuotaError("credentialUnreadable");
    }
    // A third-party proxy key must not be sent to a first-party usage endpoint.
    if (provider === "deepseek" && host !== "api.deepseek.com")
      throw new QuotaError("credentialUnreadable");
    if (provider === "glm" && !["open.bigmodel.cn", "api.z.ai"].includes(host))
      throw new QuotaError("credentialUnreadable");
    return {
      token: secret(options.apiKey, env),
      region: configuredRegion || (host === "api.z.ai" ? "global" : "cn"),
    };
  };
}
