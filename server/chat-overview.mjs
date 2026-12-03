// Only the sidebar preview crosses the user's network. Native notification
// bodies, automation instructions and other unrelated records stay upstream.
export async function chatOverview(read) {
  const timeKey = (at) =>
    at.replace(
      /(?:\.(\d+))?Z$/,
      (_, part) => `.${(part || "").padEnd(9, "0")}Z`,
    );
  const results = await Promise.allSettled([
    read("/api/issues?sort=updated_at&direction=desc&limit=1"),
    read("/api/issues?status=in_review&limit=1"),
    read("/api/autopilots?limit=100"),
    read("/api/inbox"),
    read("/api/inbox/unread-count"),
  ]);
  const value = (i) =>
    results[i].status === "fulfilled" ? results[i].value : undefined;
  const latest = value(0)?.issues?.[0];
  const last = (value(2)?.autopilots || [])
    .filter((a) => a.last_run_at)
    .sort((a, b) =>
      timeKey(b.last_run_at).localeCompare(timeKey(a.last_run_at)),
    )[0];
  const notification = (value(3) || [])
    .slice()
    .sort((a, b) =>
      timeKey(b.created_at).localeCompare(timeKey(a.created_at)),
    )[0];
  return [
    {
      kind: "system",
      id: "projects",
      title: "项目号",
      summary: latest
        ? `${latest.identifier} · ${latest.title}`
        : "项目 Issue 动态",
      at: latest?.updated_at || "",
      badge: value(1)?.total,
      unavailable: results[0].status === "rejected",
    },
    {
      kind: "system",
      id: "automations",
      title: "自动化号",
      summary: last
        ? `${last.title} · 最近运行`
        : results[2].status === "rejected"
          ? "自动化动态读取失败"
          : "暂无运行记录",
      at: last?.last_run_at || "",
      unavailable: results[2].status === "rejected",
    },
    {
      kind: "system",
      id: "tasks",
      title: "任务号",
      summary: notification?.title || "通知与待处理事项",
      at: notification?.created_at || "",
      unread: value(4)?.count,
      unavailable: results[3].status === "rejected",
    },
  ];
}
