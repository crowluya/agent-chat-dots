import { multicaGroupPort } from "./providers/multica/group-port.mjs";
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
const list = (value, field) => (Array.isArray(value) ? value : value?.[field]);

// A project has no native squad collection in v0.4.29. Its squad assignments
// are authoritative Issue assignees, not a name match or a leader's membership.
export async function projectSquads(projectIDs, upstream) {
  const port = multicaGroupPort(upstream);
  const result = {};
  for (const id of projectIDs) {
    const project = await port.project(id);
    const found = new Set(
      project.lead_type === "squad" && project.lead_id ? [project.lead_id] : [],
    );
    let offset = 0;
    for (let page = 0; ; page++) {
      if (page >= 50) fail(422, "项目的小队记录过多，请缩小项目范围后重试");
      const response = await port.projectSquadIssues(id, offset);
      if (!Array.isArray(response?.issues))
        fail(502, "项目小队响应格式无效，请重试");
      for (const issue of response.issues) {
        if (
          issue.project_id === id &&
          issue.assignee_type === "squad" &&
          issue.assignee_id
        )
          found.add(issue.assignee_id);
      }
      offset += response.issues.length;
      if (
        response.has_more === false ||
        (Number.isFinite(response.total) && offset >= response.total) ||
        (!response.has_more && response.issues.length < 100)
      )
        break;
      if (!response.issues.length) fail(502, "项目小队分页未完成，请重试");
    }
    result[id] = [...found];
  }
  return result;
}

export async function squadDetails(ids, upstream, { strict = false } = {}) {
  const port = multicaGroupPort(upstream);
  return Promise.all(
    ids.map(async (id) => {
      try {
        const [squad, rawMembers] = await Promise.all([
          port.squad(id),
          port.squadMembers(id),
        ]);
        const members = list(rawMembers, "members");
        if (squad?.id !== id || !Array.isArray(members))
          fail(502, "小队响应格式无效");
        if (strict && squad.archived_at)
          fail(400, "关联的小队已归档，请取消关联后重试");
        return { ...squad, members, member_count: members.length };
      } catch (e) {
        if (strict) throw e;
        return {
          id,
          error_status: Number.isInteger(e.status) ? e.status : 502,
          error:
            e.status === 403 || e.status === 404
              ? "小队不可访问或已移除"
              : "小队读取失败，请重试",
        };
      }
    }),
  );
}

export async function resolveGroupLinks(
  { project_ids = [], squad_ids = [], agent_ids = [] },
  upstream,
) {
  const port = multicaGroupPort(upstream);
  const project_squads = await projectSquads(project_ids, port);
  const allSquads = [
    ...new Set([...squad_ids, ...Object.values(project_squads).flat()]),
  ];
  if (allSquads.length > 10) fail(400, "关联小队最多 10 个，请减少关联项目");
  const squads = await squadDetails(allSquads, port, { strict: true });
  const agents = allSquads.length ? await port.agents() : [];
  if (!Array.isArray(agents)) fail(502, "智能体列表响应格式无效");
  const available = new Set(
    agents.filter((a) => !a.archived_at).map((a) => a.id),
  );
  const additions = squads
    .flatMap((s) => [
      s.leader_id,
      ...s.members
        .filter((m) => m.member_type === "agent")
        .map((m) => m.member_id),
    ])
    .filter((id) => available.has(id));
  const merged = [...new Set([...agent_ids, ...additions])];
  if (merged.length > 30)
    fail(400, "加入项目和小队后群成员超过 30 个，请减少关联范围");
  return { squad_ids: allSquads, agent_ids: merged, project_squads, squads };
}
