import { DEFAULT_CONNECTION } from "./connection-identity.mjs";
import { createHash } from "node:crypto";
import { replySegments } from "../src/chat-reply-model.ts";
import { reportText } from "./group-automations.mjs";
const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
const stamp = (run) => Date.parse(run.triggered_at);
const compare = (a, b) => stamp(b) - stamp(a) || b.id.localeCompare(a.id);
const earlier = (run, cursor) =>
  !cursor ||
  stamp(run) < cursor.at ||
  (stamp(run) === cursor.at && run.id < cursor.id);
const revision = (run) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        run.id,
        run.issue_id || "",
        run.task_id || "",
        run.title || "",
        run.status,
        run.completed_at || "",
        run.text || "",
        run.available,
        run.truncated,
      ]),
    )
    .digest("hex")
    .slice(0, 24);
async function pool(values, job, concurrency = 4) {
  const out = new Array(values.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(values.length, concurrency) }, async () => {
      while (next < values.length) {
        const i = next++;
        out[i] = await job(values[i], i);
      }
    }),
  );
  return out;
}
function cursorValue(raw) {
  if (!raw) return null;
  try {
    if (raw.length > 512) throw Error();
    const c = JSON.parse(Buffer.from(raw, "base64url").toString());
    if (!Number.isFinite(c.at) || !UUID.test(c.id)) throw Error();
    return c;
  } catch {
    fail(400, "自动化结果分页位置无效，请刷新。");
  }
}
export class AutopilotAccount {
  constructor(db, { connectionId = DEFAULT_CONNECTION } = {}) {
    this.connectionId = connectionId;
    this.db = db;
    db.exec(
      `CREATE TABLE IF NOT EXISTS autopilot_account_reads(user TEXT NOT NULL, workspace TEXT NOT NULL, autopilot TEXT NOT NULL, run TEXT NOT NULL, revision TEXT NOT NULL, triggered_at TEXT NOT NULL, status TEXT NOT NULL, read_at TEXT NOT NULL, PRIMARY KEY(user,workspace,autopilot,run));`,
    );
  }
  userKey(user) {
    return JSON.stringify([this.connectionId, user]);
  }
  marks(user, workspace) {
    return this.db
      .prepare(
        "SELECT * FROM autopilot_account_reads WHERE user=? AND workspace=?",
      )
      .all(this.userKey(user), workspace);
  }
  async list(read, workspace) {
    const found = new Map();
    for (let page = 0; page < 10; page++) {
      const response = await read(
        `/api/autopilots?limit=100&offset=${page * 100}`,
      );
      if (!Array.isArray(response?.autopilots)) fail(502, "自动化列表格式无效");
      for (const a of response.autopilots) {
        if (
          !UUID.test(a.id) ||
          (a.workspace_id && a.workspace_id !== workspace)
        )
          fail(502, "自动化来源无效");
        found.set(a.id, {
          id: a.id,
          title: String(a.title || ""),
          status: a.status,
          last_run_at: a.last_run_at || null,
          last_run_status: a.last_run_status || null,
        });
      }
      if (
        response.autopilots.length < 100 ||
        (Number.isFinite(response.total) && found.size >= response.total)
      )
        return [...found.values()].sort(
          (a, b) =>
            (Date.parse(b.last_run_at) || 0) -
              (Date.parse(a.last_run_at) || 0) || a.id.localeCompare(b.id),
        );
    }
    fail(409, "自动化列表过大，请先在工作台整理后重试。");
  }
  async runs(id, read, cursor, limit = 10) {
    const found = new Map();
    let hasMore = false;
    for (let page = 0; page < 30; page++) {
      const response = await read(
        `/api/autopilots/${id}/runs?limit=20&offset=${page * 20}`,
      );
      if (!Array.isArray(response?.runs)) fail(502, "自动化运行列表格式无效");
      for (const r of response.runs) {
        if (
          !UUID.test(r.id) ||
          r.autopilot_id !== id ||
          !Number.isFinite(stamp(r))
        )
          fail(502, "自动化运行来源无效");
        if (earlier(r, cursor)) found.set(r.id, r);
      }
      const rows = [...found.values()].sort(compare);
      const ended =
        response.runs.length < 20 ||
        (Number.isFinite(response.total) && (page + 1) * 20 >= response.total);
      if (rows.length > limit || ended)
        return {
          runs: rows.slice(0, limit),
          hasMore: rows.length > limit || !ended,
        };
      hasMore = !ended;
    }
    if (found.size >= limit)
      return {
        runs: [...found.values()].sort(compare).slice(0, limit),
        hasMore,
      };
    fail(409, "较早运行记录过多，请从自动化配置查看完整历史。");
  }
  async findRun(autopilot, id, read, workspace) {
    if (!UUID.test(autopilot) || !UUID.test(id))
      fail(400, "请选择有效的自动化运行");
    const detail = await read(`/api/autopilots/${autopilot}`);
    if (
      detail?.autopilot?.id !== autopilot ||
      (detail.autopilot.workspace_id &&
        detail.autopilot.workspace_id !== workspace)
    )
      fail(403, "自动化不可访问");
    for (let page = 0; page < 30; page++) {
      const response = await read(
        `/api/autopilots/${autopilot}/runs?limit=20&offset=${page * 20}`,
      );
      if (!Array.isArray(response?.runs)) fail(502, "自动化运行列表格式无效");
      const run = response.runs.find((r) => r.id === id);
      if (run) {
        if (run.autopilot_id !== autopilot || !Number.isFinite(stamp(run)))
          fail(403, "自动化运行来源无效");
        return run;
      }
      if (response.runs.length < 20) break;
    }
    fail(404, "自动化运行已不可访问，请刷新。");
  }
  async report(run, read, workspace) {
    let text = "",
      title = "",
      truncated = false;
    // Verify source permissions before showing inline results or failure text.
    if (run.issue_id) {
      if (!UUID.test(run.issue_id)) fail(502, "报告 Issue 来源无效");
      const issue = await read(`/api/issues/${run.issue_id}`);
      if (
        issue?.id !== run.issue_id ||
        (issue.workspace_id && issue.workspace_id !== workspace)
      )
        fail(403, "报告 Issue 不可访问");
      title = String(issue.title || "");
      if (run.status === "completed") {
        const response = await read(
          `/api/issues/${run.issue_id}/comments`,
          true,
        );
        const comments = response.data;
        if (!Array.isArray(comments)) fail(502, "报告评论格式无效");
        truncated = response.headers?.["x-comments-truncated"] === "true";
        text =
          comments
            .filter(
              (c) =>
                c.author_type === "agent" &&
                typeof c.content === "string" &&
                c.content.trim(),
            )
            .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
            .at(-1)?.content || reportText(run.result);
      }
    } else if (run.task_id) {
      if (!UUID.test(run.task_id)) fail(502, "报告任务来源无效");
      const logs = await read(`/api/tasks/${run.task_id}/messages`);
      if (!Array.isArray(logs)) fail(502, "自动化回复格式无效");
      if (run.status === "completed")
        text =
          reportText(run.result) ||
          replySegments(logs)
            .filter((s) => s.kind === "text")
            .map((s) => s.content)
            .join("\n\n");
    } else if (run.status === "completed") text = reportText(run.result);
    if (
      run.status === "failed" ||
      run.status === "skipped" ||
      run.status === "cancelled"
    )
      text = typeof run.failure_reason === "string" ? run.failure_reason : "";
    if (text.length > 100000) {
      text = text.slice(0, 100000);
      truncated = true;
    }
    const result = {
      id: run.id,
      autopilot_id: run.autopilot_id,
      status: run.status,
      triggered_at: run.triggered_at,
      completed_at: run.completed_at || null,
      issue_id: run.issue_id || null,
      task_id: run.task_id || null,
      source: ["manual", "schedule", "webhook"].includes(run.source)
        ? run.source
        : "other",
      text,
      title,
      truncated,
      available: true,
    };
    return { ...result, revision: revision(result) };
  }
  async feed({ user, workspace, read, autopilot = "", before = "" }) {
    if (autopilot && !UUID.test(autopilot)) fail(400, "请选择有效自动化");
    const cursor = cursorValue(before),
      all = await this.list(read, workspace),
      marks = this.marks(user, workspace),
      errors = [];
    if (autopilot && !all.some((a) => a.id === autopilot))
      fail(404, "自动化已不可访问，请刷新。");
    const sources = autopilot ? all.filter((a) => a.id === autopilot) : all;
    const limit = 10,
      candidates = new Map();
    let more = false,
      used = 0;
    // Newest source timestamps let us stop without requesting every old account.
    // Unknown source timestamps are always read, never assumed to have no runs.
    for (let start = 0; start < sources.length; start += 4) {
      const batch = sources.slice(start, start + 4),
        ordered = [...candidates.values()].sort(compare),
        cut = ordered[limit - 1];
      if (
        cut &&
        batch.every(
          (a) =>
            Number.isFinite(Date.parse(a.last_run_at)) &&
            Date.parse(a.last_run_at) < stamp(cut),
        ) &&
        sources
          .slice(start)
          .every((a) => Number.isFinite(Date.parse(a.last_run_at)))
      ) {
        more = true;
        break;
      }
      const data = await pool(batch, async (a) => {
        try {
          return { a, ...(await this.runs(a.id, read, cursor, limit + 1)) };
        } catch (e) {
          if (e.status === 401) throw e;
          errors.push({ id: a.id, status: e.status || 502 });
          return { a, runs: [], hasMore: false };
        }
      });
      for (const item of data) {
        used++;
        more ||= item.hasMore;
        for (const run of item.runs) candidates.set(run.id, run);
      }
    }
    const sorted = [...candidates.values()].sort(compare);
    more ||= sorted.length > limit || used < sources.length;
    const rows = await pool(sorted.slice(0, limit), async (run) => {
      let report;
      try {
        report = await this.report(run, read, workspace);
      } catch (e) {
        if (e.status === 401) throw e;
        report = {
          id: run.id,
          autopilot_id: run.autopilot_id,
          status: run.status,
          triggered_at: run.triggered_at,
          completed_at: run.completed_at || null,
          issue_id: run.issue_id || null,
          task_id: run.task_id || null,
          text: "",
          title: "",
          available: false,
          truncated: false,
          source: ["manual", "schedule", "webhook"].includes(run.source)
            ? run.source
            : "other",
        };
        report.revision = revision(report);
      }
      const mark = marks.find(
        (m) => m.autopilot === run.autopilot_id && m.run === run.id,
      );
      return {
        ...report,
        text: report.text.slice(0, 360),
        unread: mark?.revision !== report.revision,
      };
    });
    const accounts = all.map((a) => {
      const latest = rows.find(
        (r) =>
          r.autopilot_id === a.id && stamp(r) === Date.parse(a.last_run_at),
      );
      const mark = marks.find(
        (m) =>
          m.autopilot === a.id &&
          Date.parse(m.triggered_at) === Date.parse(a.last_run_at) &&
          (!a.last_run_status || m.status === a.last_run_status),
      );
      return {
        ...a,
        unread: latest ? latest.unread : !!a.last_run_at && !mark,
      };
    });
    const last = rows.at(-1);
    return {
      automations: accounts,
      runs: rows,
      partial: errors,
      has_more: more && !!last && !errors.length,
      next_cursor:
        more && last && !errors.length
          ? Buffer.from(
              JSON.stringify({ at: stamp(last), id: last.id }),
            ).toString("base64url")
          : null,
    };
  }
  async open({ user, workspace, read, autopilot, id, mark = false, expected }) {
    const run = await this.findRun(autopilot, id, read, workspace),
      report = await this.report(run, read, workspace);
    if (mark) {
      if (expected !== report.revision)
        fail(409, "结果已更新，请重新打开后阅读。");
      this.db
        .prepare(
          "INSERT INTO autopilot_account_reads(user,workspace,autopilot,run,revision,triggered_at,status,read_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(user,workspace,autopilot,run) DO UPDATE SET revision=excluded.revision,triggered_at=excluded.triggered_at,status=excluded.status,read_at=excluded.read_at",
        )
        .run(
          this.userKey(user),
          workspace,
          autopilot,
          id,
          report.revision,
          run.triggered_at,
          run.status,
          new Date().toISOString(),
        );
    }
    return report;
  }
}
