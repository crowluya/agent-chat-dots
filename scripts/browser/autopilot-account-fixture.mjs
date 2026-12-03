import { DatabaseSync } from "node:sqlite";
import { AutopilotAccount } from "../../server/autopilot-account.mjs";
export function createAutopilotAccountFixture(workspace) {
  const id = (n) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;
  const start = Date.now() - 600000;
  const autos = Array.from({ length: 14 }, (_, i) => ({
    id: id(i + 1),
    workspace_id: workspace,
    title:
      ["每日简报", "市场观察", "项目巡检", "任务周报"][i] ||
      "订阅自动化 " + (i + 1),
    status: "active",
    last_run_at: new Date(start - i * 3600000).toISOString(),
    last_run_status: i === 1 ? "failed" : i === 2 ? "running" : "completed",
  }));
  const runs = new Map(
    autos.map((a, i) => [
      a.id,
      Array.from({ length: 3 }, (_, j) => ({
        id: id(1000 + i * 100 + j),
        autopilot_id: a.id,
        source: j ? "manual" : "schedule",
        status: j ? "completed" : a.last_run_status,
        triggered_at: new Date(
          Date.parse(a.last_run_at) - j * 86400000,
        ).toISOString(),
        completed_at: new Date(
          Date.parse(a.last_run_at) - j * 86400000 + 1000,
        ).toISOString(),
        issue_id: i === 3 ? null : id(10000 + i * 100 + j),
        task_id: i === 3 ? id(20000 + i * 100 + j) : null,
        failure_reason: i === 1 && !j ? "隔离失败：服务商暂时不可用" : "",
        result: null,
      })),
    ]),
  );
  const db = new DatabaseSync(":memory:"),
    account = new AutopilotAccount(db);
  let denied = false,
    failed = false,
    version = 1,
    newCount = 0;
  const requests = [];
  const bodyText = () =>
    `真实结构的隔离触发结果 · 版本 ${version}\n\n` +
    "这是自动化本次执行生成的报告摘要，包含关键结论和下一步建议。".repeat(22) +
    "\n\nFULL_REPORT_MARKER";
  const read = async (url, meta = false) => {
    requests.push(url);
    const u = new URL(url, "http://fixture"),
      p = u.pathname;
    if (p === "/api/autopilots")
      return {
        autopilots: autos.slice(
          Number(u.searchParams.get("offset") || 0),
          Number(u.searchParams.get("offset") || 0) + 100,
        ),
        total: autos.length,
      };
    const match = p.match(/^\/api\/autopilots\/([^/]+)(\/runs)?$/);
    if (match) {
      const a = autos.find((a) => a.id === match[1]);
      if (!a) throw Object.assign(Error("missing"), { status: 404 });
      if (match[2]) {
        if (failed && a.id === autos[1].id)
          throw Object.assign(Error("temporary"), { status: 503 });
        const rows = runs.get(a.id),
          offset = Number(u.searchParams.get("offset") || 0),
          limit = Number(u.searchParams.get("limit") || 20);
        return { runs: rows.slice(offset, offset + limit), total: rows.length };
      }
      return {
        autopilot: {
          ...a,
          execution_mode: a.id === autos[3].id ? "run_only" : "create_issue",
          assignee_id: "ee8f7474-7406-4178-b8bc-5085f62f9ec2",
          description: "隔离自动化配置，不执行真实 Agent",
          can_write: false,
        },
        triggers: [],
      };
    }
    if (p.startsWith("/api/issues/")) {
      if (denied) throw Object.assign(Error("报告不可访问"), { status: 403 });
      if (p.endsWith("/comments")) {
        const data = [
          {
            author_type: "agent",
            created_at: new Date(start).toISOString(),
            content: bodyText(),
          },
        ];
        return meta ? { data, headers: {} } : data;
      }
      return {
        id: p.split("/")[3],
        workspace_id: workspace,
        title: "本次触发报告 · " + p.split("/")[3].slice(-4),
        description: bodyText(),
        status: "done",
        priority: "medium",
      };
    }
    if (p.startsWith("/api/tasks/")) {
      if (denied) throw Object.assign(Error("报告不可访问"), { status: 403 });
      return [
        { seq: 1, task_id: p.split("/")[3], type: "text", content: bodyText() },
      ];
    }
    throw Error("Unexpected fixture " + url);
  };
  return {
    close: () => db.close(),
    async handle(req, url) {
      const p = url.pathname;
      if (p === "/__qa/autopilot-account") {
        if (url.searchParams.has("denied"))
          denied = url.searchParams.get("denied") === "1";
        if (url.searchParams.has("failed"))
          failed = url.searchParams.get("failed") === "1";
        if (url.searchParams.has("update")) version++;
        if (url.searchParams.has("new")) {
          newCount++;
          const a = autos[0],
            at = new Date(start + newCount * 60000).toISOString();
          runs
            .get(a.id)
            .unshift({
              ...runs.get(a.id)[0],
              id: id(50000 + newCount),
              triggered_at: at,
              completed_at: at,
            });
          a.last_run_at = at;
        }
        return {
          data: {
            version,
            denied,
            failed,
            readMarks: account.marks("qa-user", workspace).length,
            requests: requests.length,
            triggerCalls: 0,
          },
        };
      }
      const auth = { user: "qa-user", workspace, read };
      try {
        if (p === "/app/autopilot-feed")
          return {
            data: await account.feed({
              ...auth,
              autopilot: url.searchParams.get("autopilot") || "",
              before: url.searchParams.get("before") || "",
            }),
          };
        if (p === "/app/autopilot-report")
          return {
            data: await account.open({
              ...auth,
              autopilot: url.searchParams.get("autopilot"),
              id: url.searchParams.get("run"),
            }),
          };
        if (p === "/app/autopilot-read") {
          let raw = "";
          for await (const chunk of req) raw += chunk;
          const v = JSON.parse(raw);
          await account.open({
            ...auth,
            autopilot: v.autopilot_id,
            id: v.run_id,
            mark: true,
            expected: v.revision,
          });
          return { data: { read: true } };
        }
        if (
          p === "/api/autopilots" ||
          p.startsWith("/api/autopilots/") ||
          p.startsWith("/api/issues/")
        )
          return { data: await read(p + url.search) };
      } catch (e) {
        return { data: { error: e.message }, status: e.status || 500 };
      }
      return null;
    },
  };
}
