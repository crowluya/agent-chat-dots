import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { readOrcaConfig } from "../server/providers/orca/config.mjs";

test("Orca access reloads a replacement grant file and fails closed on invalid input", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "orca-access-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = path.join(dir, "provider.json");
  const grant = {
    userId: randomUUID(),
    workspaceId: randomUUID(),
    projectIds: [],
    botIds: [randomUUID(), randomUUID()],
  };
  const replace = async (data) => {
    await writeFile(config + ".new", JSON.stringify(data), { mode: 0o600 });
    await rename(config + ".new", config);
  };
  await replace({ grants: [grant] });
  const chat = await readOrcaConfig(config, dir);
  t.after(() => chat.close());
  const access = () => chat.access(grant.userId, grant.workspaceId);
  assert.deepEqual([...access().botIds], grant.botIds);
  await replace({ grants: [{ ...grant, botIds: grant.botIds.slice(1) }] });
  assert.deepEqual([...access().botIds], grant.botIds.slice(1));
  await replace({
    grants: [{ ...grant, botIds: null, manageBotIds: grant.botIds }],
  });
  assert.equal(access(), undefined);
  await replace({ grants: [grant] });
  assert.deepEqual([...access().botIds], grant.botIds);
});
