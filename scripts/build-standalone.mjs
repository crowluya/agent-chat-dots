import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
await build({
  entryPoints: ["src/prototype.tsx"],
  bundle: true,
  minify: true,
  format: "iife",
  outfile: "output/prototype/site/offline.js",
  define: { "process.env.NODE_ENV": '"production"' },
});
const js = await readFile("output/prototype/site/offline.js", "utf8");
const css = await readFile("output/prototype/site/offline.css", "utf8");
await writeFile(
  "output/prototype/site/agent-chat-sol.html",
  `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Agent Chat Dots · 可交互原型</title><style>${css}</style></head><body><div id="root"></div><script>${js.replaceAll("</script", "<\\/script")}</script></body></html>`,
);
console.log("Standalone: output/prototype/site/agent-chat-sol.html");
