import { multicaGroupPort } from "./providers/multica/group-port.mjs";
import { replySegments } from "../src/chat-reply-model.ts";
// Delivery subscriptions are local to a group. Native Autopilots keep their
// independent issues/tasks; this reader never writes or dispatches native work.
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
export async function validateAutomations(
  value,
  previous,
  upstream,
  workspace,
) {
  const port = multicaGroupPort(upstream);
  if (!Array.isArray(value) || value.length > 10)
    fail(400, "每群最多关联 10 个自动化");
  const seen = new Set(),
    result = [];
  for (const item of value) {
    if (
      !item ||
      typeof item.id !== "string" ||
      !/^[a-f0-9-]{36}$/i.test(item.id) ||
      typeof item.enabled !== "boolean" ||
      seen.has(item.id)
    )
      fail(400, "自动化关联格式无效");
    const detail = await port.automation(item.id),
      ap = detail?.autopilot;
    if (
      ap?.id !== item.id ||
      (ap.workspace_id && ap.workspace_id !== workspace)
    )
      fail(403, "自动化不属于当前工作区或不可访问");
    seen.add(item.id);
    const old = previous?.find((p) => p.id === item.id);
    result.push({
      id: item.id,
      title: typeof ap.title === "string" ? ap.title : "自动化",
      enabled: item.enabled,
      since: old?.since || new Date().toISOString(),
    });
  }
  return result;
}
export function reportText(result) {
  if (typeof result === "string") return result.trim();
  if (!result || Array.isArray(result) || typeof result !== "object") return "";
  for (const key of [
    "content",
    "text",
    "summary",
    "output",
    "message",
    "result",
  ]) {
    const text = typeof result[key] === "string" ? result[key].trim() : "";
    if (text) return text;
  }
  return "";
}
export class GroupAutomationFeed {
  constructor({ db, insert }) {
    this.db = db;
    this.insert = insert;
    this.access = new Map();
    db.exec(
      "CREATE TABLE IF NOT EXISTS automation_cursors(room TEXT NOT NULL, autopilot TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(room,autopilot));",
    );
  }
  state(k, id) {
    const row = this.db
      .prepare(
        "SELECT data FROM automation_cursors WHERE room=? AND autopilot=?",
      )
      .get(k, id);
    return row ? JSON.parse(row.data) : {};
  }
  save(k, id, state) {
    this.db
      .prepare(
        "INSERT INTO automation_cursors(room,autopilot,data) VALUES(?,?,?) ON CONFLICT(room,autopilot) DO UPDATE SET data=excluded.data",
      )
      .run(k, id, JSON.stringify(state));
  }
  visible(k, entry) {
    return (
      !entry.automation ||
      this.access.get(JSON.stringify([k, entry.automation.id])) === true
    );
  }
  authorization(k) {
    return Object.fromEntries(
      this.db
        .prepare(
          "SELECT DISTINCT json_extract(data,'$.automation.id') AS id FROM entries WHERE room=? AND json_extract(data,'$.automation.id') IS NOT NULL",
        )
        .all(k)
        .map((row) => [
          row.id,
          this.access.get(JSON.stringify([k, row.id])) === true,
        ]),
    );
  }
  status(k, group) {
    return (group.automations || []).map((b) => ({
      ...b,
      ...this.state(k, b.id),
    }));
  }
  async checkSource(source, auth, reads) {
    const issue = source.issue_id,
      task = source.task_id;
    const key = issue ? `issue:${issue}` : task ? `task:${task}` : null;
    if (!key) return;
    if (!reads.has(key))
      reads.set(
        key,
        (async () => {
          if (issue) {
            const row = await multicaGroupPort(auth.upstream, auth.page).issue(
              issue,
            );
            if (
              row?.id !== issue ||
              (row.workspace_id && row.workspace_id !== auth.workspace)
            )
              fail(403, "报告 Issue 不可访问");
          } else {
            const rows = await multicaGroupPort(
              auth.upstream,
              auth.page,
            ).checkTaskAccess(task);
            if (!Array.isArray(rows)) fail(502, "报告任务权限响应格式无效");
          }
        })(),
      );
    return reads.get(key);
  }
  async authorizeHistory(k, binding, auth, reads) {
    const rows = this.db
      .prepare(
        "SELECT id,data FROM entries WHERE room=? AND json_extract(data,'$.automation.id')=?",
      )
      .all(k, binding.id);
    const legacy = rows.filter((row) => {
      const a = JSON.parse(row.data).automation;
      return !a.issue_id && !Object.hasOwn(a, "task_id");
    });
    const sources = new Map();
    // Old task reports stored only a run ID. Resolve that provenance before
    // granting access, including paused/unlinked subscriptions and restarts.
    if (legacy.length) {
      const wanted = new Set(
        legacy.map((row) => JSON.parse(row.data).automation.run_id),
      );
      for (let page = 0; page < 20 && wanted.size; page++) {
        const result = await multicaGroupPort(
          auth.upstream,
          auth.page,
        ).automationRuns(binding.id, page * 100);
        if (!Array.isArray(result?.runs)) fail(502, "历史报告来源读取失败");
        for (const run of result.runs)
          if (wanted.has(run.id)) {
            if (run.autopilot_id !== binding.id) fail(403, "历史报告来源无效");
            sources.set(run.id, run);
            wanted.delete(run.id);
          }
        if (result.runs.length < 100) break;
      }
      if (wanted.size) fail(403, "历史报告来源尚未核实");
    }
    for (const row of rows) {
      const entry = JSON.parse(row.data),
        a = entry.automation;
      const source = sources.get(a.run_id) || a;
      await this.checkSource(source, auth, reads);
      if (sources.has(a.run_id)) {
        entry.automation = {
          ...a,
          issue_id: source.issue_id || null,
          task_id: source.task_id || null,
        };
        this.db
          .prepare("UPDATE entries SET data=? WHERE room=? AND id=?")
          .run(JSON.stringify(entry), k, row.id);
      }
    }
  }
  async sync(k, group, auth) {
    const historical = this.db
      .prepare(
        "SELECT DISTINCT json_extract(data,'$.automation.id') AS id FROM entries WHERE room=? AND json_extract(data,'$.automation.id') IS NOT NULL",
      )
      .all(k)
      .map((row) => ({ id: row.id, enabled: false }));
    const bindings = [
      ...new Map(
        [...historical, ...(group.automations || [])].map((b) => [b.id, b]),
      ).values(),
    ];
    for (const binding of bindings) {
      const accessKey = JSON.stringify([k, binding.id]),
        state = this.state(k, binding.id);
      try {
        const detail = await multicaGroupPort(
            auth.upstream,
            auth.page,
          ).automation(binding.id),
          ap = detail?.autopilot;
        if (
          ap?.id !== binding.id ||
          (ap.workspace_id && ap.workspace_id !== auth.workspace)
        )
          fail(403, "自动化不可访问");
        const sourceReads = new Map();
        await this.authorizeHistory(k, binding, auth, sourceReads);
        if (!binding.enabled || group.status === "archived") {
          this.access.set(accessKey, true);
          this.save(k, binding.id, {
            ...state,
            title: ap.title,
            automation_status: ap.status,
            checked_at: new Date().toISOString(),
            error: "",
          });
          continue;
        }
        const floor = Math.max(
          Date.parse(binding.since),
          Date.parse(state.through || binding.since),
        );
        if (!Number.isFinite(floor)) fail(502, "自动化同步起点无效");
        const found = new Map();
        let finished = false;
        for (let page = 0; page < 20; page++) {
          const response = await multicaGroupPort(
            auth.upstream,
            auth.page,
          ).automationRuns(binding.id, page * 100);
          if (!Array.isArray(response?.runs))
            fail(502, "自动化运行列表格式无效");
          let older = false;
          for (const run of response.runs) {
            if (
              run.autopilot_id !== binding.id ||
              !run.id ||
              !Number.isFinite(Date.parse(run.triggered_at))
            )
              fail(502, "自动化运行来源无效");
            if (Date.parse(run.triggered_at) < floor) {
              older = true;
              continue;
            }
            found.set(run.id, run);
          }
          if (response.runs.length < 100 || older) {
            finished = true;
            break;
          }
        }
        if (!finished)
          fail(409, "待同步运行过多，请先缩小自动化运行范围；没有跳过未读结果");
        let through = Math.max(
            floor,
            ...[...found.values()].map((r) => Date.parse(r.triggered_at)),
          ),
          pending = [];
        for (const run of [...found.values()].sort(
          (a, b) => Date.parse(a.triggered_at) - Date.parse(b.triggered_at),
        )) {
          const source = `automation:${binding.id}:${run.id}`;
          if (
            this.db
              .prepare("SELECT id FROM entries WHERE room=? AND source=?")
              .get(k, source)
          )
            continue;
          if (
            !["completed", "failed", "cancelled", "skipped"].includes(
              run.status,
            )
          ) {
            pending.push(Date.parse(run.triggered_at));
            continue;
          }
          let content = "";
          if (run.status === "completed") {
            await this.checkSource(run, auth, sourceReads);
            if (run.issue_id) {
              if (run.issue_id === group.issue_id)
                fail(409, "该自动化正在使用群记录 Issue，无法作为独立报告推送");
              const issue = await multicaGroupPort(
                auth.upstream,
                auth.page,
              ).issue(run.issue_id);
              if (
                issue.id !== run.issue_id ||
                (issue.workspace_id && issue.workspace_id !== auth.workspace)
              )
                fail(403, "报告 Issue 不可访问");
              const comments = await multicaGroupPort(
                auth.upstream,
                auth.page,
              ).commentsPage(run.issue_id);
              if (comments.coverage === "partial")
                fail(409, "报告评论未完整读取，稍后重试");
              content =
                comments.items
                  .filter((c) => c.author_type === "agent" && c.content?.trim())
                  .sort(
                    (a, b) =>
                      Date.parse(a.created_at) - Date.parse(b.created_at),
                  )
                  .at(-1)?.content || reportText(run.result);
            } else {
              content = reportText(run.result);
              if (!content && run.task_id) {
                const logs = await multicaGroupPort(
                  auth.upstream,
                  auth.page,
                ).logs(run.task_id);
                if (!Array.isArray(logs)) fail(502, "自动化回复格式无效");
                content = replySegments(logs)
                  .filter((s) => s.kind === "text")
                  .map((s) => s.content)
                  .join("\n\n");
              }
            }
            if (!content) {
              if (
                run.completed_at &&
                Date.now() - Date.parse(run.completed_at) >= 120000
              )
                content =
                  "本次自动化已完成，暂无文字结果；可从来源查看运行记录。";
              else {
                pending.push(Date.parse(run.triggered_at));
                continue;
              }
            }
          } else
            content = `自动化${{ failed: "执行失败", cancelled: "已取消", skipped: "未执行" }[run.status]}。${run.failure_reason || ""}`;
          // Recheck subscription after upstream waits; concurrent unlink/archive
          // must not admit a late result. The caller supplies a fresh getter.
          const current = auth.getGroup ? await auth.getGroup() : group;
          if (
            current.status === "archived" ||
            !current.automations?.some(
              (b) =>
                b.id === binding.id && b.enabled && b.since === binding.since,
            )
          )
            break;
          this.insert(k, source, {
            role: "assistant",
            agent_id: ap.assignee_type === "agent" ? ap.assignee_id : undefined,
            speaker: ap.title,
            content,
            created_at: run.completed_at || run.triggered_at,
            local_only: true,
            message_kind: "automation_report",
            automation: {
              id: binding.id,
              title: ap.title,
              run_id: run.id,
              status: run.status,
              issue_id: run.issue_id || null,
              task_id: run.task_id || null,
              triggered_at: run.triggered_at,
            },
          });
        }
        if (pending.length) through = Math.min(through, ...pending);
        this.access.set(accessKey, true);
        this.save(k, binding.id, {
          title: ap.title,
          automation_status: ap.status,
          pending: pending.length,
          through: new Date(through).toISOString(),
          checked_at: new Date().toISOString(),
          error: "",
        });
      } catch (e) {
        // Unverified sources must not remain visible through cached content.
        this.access.delete(accessKey);
        this.save(k, binding.id, {
          ...state,
          checked_at: new Date().toISOString(),
          error: [401, 403, 404, 410].includes(e.status)
            ? "自动化或报告已不可访问，请核对权限。"
            : "自动化结果同步失败，未跳过未读结果，请重试。",
        });
      }
    }
  }
}
