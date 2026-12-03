import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseDevin, META } from "../server/quota-providers.mjs";
test("Devin card renders remaining percentages, reset times, extra balance and errors without confusing credits or Codex", async (t) => {
  const dir = path.resolve(".local/render-tests");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `devin-card-${process.pid}.mjs`);
  t.after(() => rm(file, { force: true }));
  const bundle = await build({
    stdin: {
      contents: "export {ProviderCard} from './src/quota-page.tsx';",
      resolveDir: process.cwd(),
      loader: "tsx",
    },
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    packages: "external",
  });
  await writeFile(file, bundle.outputFiles[0].text);
  const { ProviderCard } = await import(pathToFileURL(file).href);
  const item = {
    provider: "devin",
    ...META.devin,
    ...parseDevin({
      userStatus: {
        planStatus: {
          planInfo: { planName: "Pro" },
          dailyQuotaRemainingPercent: 80,
          weeklyQuotaRemainingPercent: 45,
          weeklyQuotaResetAtUnix: "1793520000",
          overageBalanceMicros: 0,
        },
      },
    }),
    state: "ok",
    resetCards: null,
    fetchedAt: "2026-10-27T06:00:00Z",
    message: null,
  };
  const html = renderToStaticMarkup(
    createElement(ProviderCard, {
      item,
      now: Date.parse("2026-10-27T06:00:00Z"),
    }),
  );
  assert.match(html, /Devin/);
  assert.match(html, /Pro/);
  assert.match(html, /日窗口/);
  assert.match(html, /周窗口/);
  assert.match(html, /value="80"/);
  assert.match(html, /value="45"/);
  assert.match(html, /额外用量余额/);
  assert(!html.includes("不限额"));
  assert(!html.includes("Codex"));
  const missing = renderToStaticMarkup(
    createElement(ProviderCard, {
      item: {
        ...item,
        state: "unconfigured",
        windows: [],
        balances: [],
        message: "尚未关联此账户，请联系管理员配置。",
      },
      now: 0,
    }),
  );
  assert.match(missing, /未关联账户/);
  assert(!missing.includes("<progress"));
  const stale = renderToStaticMarkup(
    createElement(ProviderCard, {
      item: {
        ...item,
        state: "stale",
        isStale: true,
        message: "无法连接服务商，请检查网络后重试。",
      },
      now: 0,
    }),
  );
  assert.match(stale, /数据已过期/);
  assert.match(stale, /上次成功同步/);
});
