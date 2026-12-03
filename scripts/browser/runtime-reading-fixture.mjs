// Real temporary files and gateway. Never reads a user's computer directories.
import { filesFixture } from "../../tests/helpers/files-fixture.mjs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createServer } from "node:http";
const fixture = await filesFixture({
  directBrowsing: true,
  wholeComputer: true,
});
const content = Array.from(
  { length: 150 },
  (_, i) =>
    `## Runtime section ${i + 1}\n\n` +
    "Read this temporary document. ".repeat(20) +
    "\n\n",
).join("");
await writeFile(path.join(fixture.root, "README.md"), content);
await writeFile(path.join(fixture.root, "other.md"), content);
const control = createServer(async (req, res) => {
  if (req.url === "/shorten") {
    await writeFile(
      path.join(fixture.root, "README.md"),
      "# Changed file\n\nA new document version.\n",
    );
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true }));
});
await new Promise((r) => control.listen(4488, "127.0.0.1", r));
console.log(
  JSON.stringify({
    pid: process.pid,
    url: fixture.url,
    control: "http://127.0.0.1:4488",
    synthetic: true,
  }),
);
let stopping = false;
process.on("SIGTERM", async () => {
  if (stopping) return;
  stopping = true;
  await fixture.close();
  await new Promise((r) => control.close(r));
});
