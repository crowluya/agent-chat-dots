import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("reset-card UI distinguishes zero from query failure, marks stale and expired data, and exposes no redeem action", async (t) => {
  const dir = path.resolve(".local/render-tests");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `reset-cards-${process.pid}.mjs`);
  t.after(() => rm(file, { force: true }));
  const bundle = await build({
    stdin: {
      contents:
        "export {CodexResetCardsView} from './src/quota-reset-cards.tsx'",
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
  const { CodexResetCardsView } = await import(pathToFileURL(file).href);
  const now = Date.parse("2026-10-20T00:00:00Z");
  const base = {
    availableCount: 0,
    cards: [],
    state: "ok",
    fetchedAt: "2026-10-19T00:00:00Z",
    isStale: false,
    message: null,
  };
  const render = (data) =>
    renderToStaticMarkup(createElement(CodexResetCardsView, { data, now }));
  const zero = render(base);
  assert.match(zero, /可用 0 张/);
  const failed = render({
    ...base,
    availableCount: null,
    state: "error",
    message: "查询失败",
  });
  assert.match(failed, /可用张数未知/);
  assert(!failed.includes("可用 0 张"));
  const cards = render({
    ...base,
    availableCount: 1,
    state: "stale",
    isStale: true,
    message: "网络异常",
    cards: [
      {
        id: "1",
        type: "codex_rate_limits",
        status: "available",
        grantedAt: null,
        expiresAt: "2026-10-30T03:00:00+08:00",
        redeemedAt: null,
      },
      {
        id: "2",
        type: "unknown",
        status: "available",
        grantedAt: null,
        expiresAt: "2026-10-19T00:00:00Z",
        redeemedAt: null,
      },
    ],
  });
  assert.match(cards, /上次已知数据/);
  assert.match(cards, /完整额度重置/);
  assert.match(cards, /已到期/);
  assert(!cards.includes("<button"));
  assert(!cards.includes("<form"));
});
