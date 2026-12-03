// Real, read-only provider verification. No Multica API or model requests.
// Bind APP_QUOTA_USER_ID + APP_QUOTA_WORKSPACE_IDS before invoking.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import os from "node:os";
import { QuotaService } from "../server/quota.mjs";

const user = process.env.APP_QUOTA_USER_ID;
const workspace = process.env.APP_QUOTA_WORKSPACE_IDS?.split(",")[0]?.trim();
if (!user || !workspace)
  throw new Error("Set explicit quota owner/workspace binding first.");
const files = [
  process.env.APP_QUOTA_OPENCODE_CONFIG ||
    path.join(os.homedir(), ".config/opencode/opencode.json"),
  process.env.APP_QUOTA_CODEX_AUTH_FILE ||
    path.join(
      process.env.CODEX_HOME || path.join(os.homedir(), ".codex"),
      "auth.json",
    ),
];
files.push(
  process.env.APP_QUOTA_DEVIN_CREDENTIALS_FILE ||
    path.join(
      process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local/share"),
      "devin/credentials.toml",
    ),
);
const digest = async (file) =>
  readFile(file)
    .then((b) => createHash("sha256").update(b).digest("hex"))
    .catch(() => null);
const before = await Promise.all(files.map(digest));
const result = await new QuotaService().snapshots(user, workspace);
const after = await Promise.all(files.map(digest));
const unchanged = before.every((hash, i) => hash === after[i]);
const evidence = {
  checkedAt: new Date().toISOString(),
  credentialFilesUnchanged: unchanged,
  ...result,
};
const output = process.argv.indexOf("--output");
if (output >= 0) {
  const file = path.resolve(process.argv[output + 1]);
  if (!file.startsWith(path.resolve(".local") + path.sep))
    throw new Error("Verification output must stay in ignored .local/.");
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(evidence, null, 2), { mode: 0o600 });
}
console.log(
  JSON.stringify(
    {
      checkedAt: evidence.checkedAt,
      credentialFilesUnchanged: unchanged,
      providers: result.providers.map((p) => ({
        provider: p.provider,
        state: p.state,
        windowKinds: p.windows.map((w) => w.kind),
        balanceCurrencies: p.balances.map((b) => b.currency),
        errorCode: p.errorCode,
        ...(p.resetCards
          ? {
              resetCards: {
                state: p.resetCards.state,
                availableCount: p.resetCards.availableCount,
                recordCount: p.resetCards.cards.length,
                errorCode: p.resetCards.errorCode,
              },
            }
          : {}),
      })),
    },
    null,
    2,
  ),
);
if (
  !unchanged ||
  result.providers.some(
    (p) => p.state !== "ok" || (p.resetCards && p.resetCards.state !== "ok"),
  )
)
  process.exitCode = 1;
