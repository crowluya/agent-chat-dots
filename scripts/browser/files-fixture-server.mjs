// Actual temporary files and application gateway; native chat transport is simulated.
import { filesFixture, ids } from "../../tests/helpers/files-fixture.mjs";
const fixture = await filesFixture({
  emptyRegistry: process.argv.includes("--directory-settings"),
  wholeComputer: process.argv.includes("--whole-computer"),
  withoutAgents: process.argv.includes("--without-agents"),
  directBrowsing: process.argv.includes("--direct-browsing"),
});
console.log(
  JSON.stringify({
    url: fixture.url,
    session: ids.session,
    other: ids.other,
    group: ids.group,
    workspace: ids.workspace,
  }),
);
let closing = false;
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    await fixture.close();
    process.exit(0);
  });
