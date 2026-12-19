import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { pathToFileURL } from "node:url";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
test("usage chart renders M grid ticks, date labels and keyboard accessible exact token values", async () => {
  const dir = await mkdtemp(path.resolve(".usage-chart-test-"));
  try {
    const out = path.join(dir, "chart.mjs");
    await build({
      entryPoints: ["src/usage-trend.tsx"],
      outfile: out,
      bundle: true,
      platform: "node",
      format: "esm",
      packages: "external",
      jsx: "automatic",
    });
    const { UsageTrend } = await import(pathToFileURL(out).href);
    const html = renderToStaticMarkup(
      createElement(UsageTrend, {
        points: [
          ["2026-10-22", 16_700_000],
          ["2026-10-23", 0],
        ],
        start: "2026-10-22",
        end: "2026-10-23",
        weekly: false,
      }),
    );
    assert.match(html, />20M<\/span>/);
    assert.match(html, />15M<\/span>/);
    assert.match(html, />0M<\/span>/);
    assert.doesNotMatch(html, />\d+\.\d+M<\/span>/);
    assert.match(html, /16,700,000/);
    assert.match(html, /height:83.5%/);
    assert.equal((html.match(/type="button"/g) || []).length, 3);
    assert.equal(
      (html.match(/type="button" class="native-token-bar"/g) || []).length,
      2,
    );
    assert.match(
      html,
      /class="usage-peak">峰值 · 2026-10-22 · 16,700,000<\/button>/,
    );
    assert.match(html, /10-22/);
    assert.match(html, /aria-label="2026-10-23/);
    assert.doesNotMatch(html, /NaN|Infinity/);
    const hourly = renderToStaticMarkup(
      createElement(UsageTrend, {
        points: Array.from({ length: 24 }, (_, h) => [
          `2026-10-23T${String(h).padStart(2, "0")}:00`,
          h === 14 ? 4_250_000 : 0,
        ]),
        start: "2026-10-23",
        end: "2026-10-23",
        weekly: false,
        hourly: true,
      }),
    );
    assert.equal((hourly.match(/type="button"/g) || []).length, 25);
    assert.equal(
      (hourly.match(/type="button" class="native-token-bar"/g) || []).length,
      24,
    );
    assert.match(
      hourly,
      /class="usage-peak">峰值 · 14:00 · 4,250,000<\/button>/,
    );
    assert.match(hourly, /14:00–15:00/);
    assert.match(hourly, /4,250,000/);
    assert.match(hourly, />23:00<\/small>/);
    assert.doesNotMatch(hourly, /NaN|Infinity/);
    const distribution = renderToStaticMarkup(
      createElement(UsageTrend, {
        points: [["2026-10-19/2026-11-17 14:00", 4250000]],
        start: "2026-10-19",
        end: "2026-11-17",
        weekly: false,
        hourly: true,
        distribution: true,
      }),
    );
    assert.match(distribution, /2026-10-19–2026-11-17 14:00–15:00/);
    assert.match(distribution, />14:00<\/small>/);
    const small = renderToStaticMarkup(
      createElement(UsageTrend, {
        points: [["2026-10-23", 785_500]],
        start: "2026-10-23",
        end: "2026-10-23",
        weekly: false,
      }),
    );
    assert.match(small, />800K<\/span>/);
    assert.match(small, />0K<\/span>/);
    assert.match(small, /千 Tokens/);
    assert.match(small, /785,500/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
