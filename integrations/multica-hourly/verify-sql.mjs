// Runs only against a disposable, network-isolated PostgreSQL container.
import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
const run = promisify(execFile);
const docker = async (args) =>
  (
    await run("docker", args, { timeout: 30000, maxBuffer: 1024 * 1024 })
  ).stdout.trim();
const root = path.dirname(fileURLToPath(import.meta.url));
const source = await fs.readFile(path.join(root, "usage_hourly.go"), "utf8");
const sql = source.match(/h\.DB\.Query\(r\.Context\(\), `([\s\S]*?)`,/)?.[1];
if (!sql) throw Error("Native hourly SQL was not found");
const w = "11111111-1111-4111-8111-111111111111",
  other = "22222222-2222-4222-8222-222222222222",
  r = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  r2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
let cid;
try {
  cid = await docker([
    "run",
    "--rm",
    "--name",
    `acs-hourly-sql-${Date.now()}`,
    "--label",
    "acs-hourly-test=true",
    "--network",
    "none",
    "--tmpfs",
    "/var/lib/postgresql/data:rw",
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-d",
    "pgvector/pgvector:pg17",
  ]);
  const deadline = Date.now() + 25000;
  while (true) {
    try {
      await docker([
        "exec",
        cid,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
      ]);
      break;
    } catch (e) {
      if (Date.now() > deadline) throw e;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  const psql = (sql) =>
    docker([
      "exec",
      cid,
      "psql",
      "-X",
      "-q",
      "-A",
      "-t",
      "-F",
      "\t",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "postgres",
      "-c",
      sql,
    ]);
  const samples = [
    [w, r, "2026-10-22T15:00Z", 9000],
    [w, r, "2026-10-22T16:00Z", 100],
    [w, r, "2026-10-22T16:00Z", 200],
    [w, r, "2026-10-23T06:00Z", 400],
    [w, r, "2026-10-23T16:00Z", 9000],
    [w, r2, "2026-10-23T06:00Z", 800],
    [other, r2, "2026-10-23T06:00Z", 10000],
    [w, r, "2026-11-01T06:00Z", 9000],
    [w, r, "2026-11-01T08:00Z", 50],
    [w, r, "2026-11-01T09:00Z", 70],
    [w, r, "2026-11-02T08:00Z", 9000],
  ];
  await psql(`CREATE TABLE task_usage_hourly(workspace_id uuid,runtime_id uuid,bucket_hour timestamptz,input_tokens bigint,output_tokens bigint,cache_read_tokens bigint,cache_write_tokens bigint);
 INSERT INTO task_usage_hourly VALUES ${samples.map(([ws, rt, at, n]) => `('${ws}','${rt}','${at}',${n},${n / 10},${n / 5},${(n * 3) / 10})`).join(",")};`);
  const query = async (start, end, rt, tz) => {
    const result = await psql(
      `PREPARE usage(uuid,timestamptz,timestamptz,uuid,text) AS ${sql}; EXECUTE usage('${w}','${start}','${end}',${rt ? `'${rt}'` : "NULL"},'${tz}');`,
    );
    return result
      ? result.split("\n").map((row) => row.split("\t").map(Number))
      : [];
  };
  assert.deepEqual(
    await query("2026-10-22T16:00Z", "2026-10-23T16:00Z", r, "Asia/Shanghai"),
    [
      [0, 300, 30, 60, 90],
      [14, 400, 40, 80, 120],
    ],
  );
  assert.deepEqual(
    await query(
      "2026-10-22T16:00Z",
      "2026-10-23T16:00Z",
      null,
      "Asia/Shanghai",
    ),
    [
      [0, 300, 30, 60, 90],
      [14, 1200, 120, 240, 360],
    ],
  );
  assert.deepEqual(
    await query("2026-10-24T16:00Z", "2026-10-25T16:00Z", r, "Asia/Shanghai"),
    [],
  );
  assert.deepEqual(
    await query(
      "2026-11-01T07:00Z",
      "2026-11-02T08:00Z",
      r,
      "America/Los_Angeles",
    ),
    [[1, 120, 12, 24, 36]],
  );
  console.log(
    JSON.stringify({
      passed: 4,
      source: "native handler SQL",
      isolatedPostgres: true,
      existingServicesChanged: false,
      handlerAuthIntegration: false,
    }),
  );
} finally {
  if (cid) await docker(["stop", "--time", "5", cid]);
}
