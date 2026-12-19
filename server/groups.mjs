import { multicaGroupPort } from "./providers/multica/group-port.mjs";
import { DEFAULT_CONNECTION, scopeIdentity } from "./connection-identity.mjs";
import { validateAutomations } from "./group-automations.mjs";
import { readFile, mkdir, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import {
  validateGroupResources,
  bindNativeResources,
  resourceFingerprint,
} from "./group-resources.mjs";
import { resolveGroupLinks, squadDetails } from "./group-directory.mjs";
import {
  groupMembers,
  multicaMember,
  parseGroupMembers,
} from "./group-members.mjs";

const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const ids = (value, label, limit) => {
  if (
    !Array.isArray(value) ||
    value.some((id) => typeof id !== "string" || !id)
  )
    fail(400, `${label}格式无效`);
  const result = [...new Set(value)];
  if (result.length > limit) fail(400, `${label}最多 ${limit} 个`);
  return result;
};
// Only app-owned group configuration lives here. Messages, tasks, projects and
// their permissions remain authoritative in Multica. Single-process storage.
export class GroupStore {
  constructor(file, { connectionId = DEFAULT_CONNECTION, orcaGroups } = {}) {
    this.connectionId = connectionId;
    this.file = file;
    this.tail = Promise.resolve();
    this.operations = new Map();
    this.orcaGroups = orcaGroups;
  }
  scopeKey(user, workspace) {
    return scopeIdentity(this.connectionId, user, workspace);
  }
  async read() {
    let db;
    try {
      db = JSON.parse(await readFile(this.file, "utf8"));
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      db = { schema: 2, scopes: {} };
    }
    return db;
  }
  async transaction(action, write = true) {
    // Renames are atomic: readers can use the last committed snapshot without
    // waiting behind a native session creation, and never rewrite the store.
    if (!write) return action(await this.read());
    const next = this.tail.then(async () => {
      const db = await this.read();
      const result = await action(db);
      await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
      const temporary = this.file + "." + randomUUID() + ".tmp";
      await writeFile(temporary, JSON.stringify(db), { mode: 0o600 });
      await rename(temporary, this.file);
      return result;
    });
    this.tail = next.catch(() => {});
    return next;
  }
  operation(key, action) {
    const previous = this.operations.get(key) || Promise.resolve();
    const next = previous.catch(() => {}).then(action);
    this.operations.set(key, next);
    const clear = () => {
      if (this.operations.get(key) === next) this.operations.delete(key);
    };
    next.then(clear, clear);
    return next;
  }
  update(action, { scope, groupID, viewID }) {
    // Keep native side effects ordered for this group only. Validation happens
    // outside the file write queue; the final atomic commit only merges its
    // changed fields into the latest file, preserving other groups and views.
    const key = JSON.stringify([
      scope,
      viewID === undefined ? "group" : "view",
      groupID || viewID || randomUUID(),
    ]);
    return this.operation(key, async () => {
      const before = await this.read(),
        draft = structuredClone(before);
      const result = await action(draft);
      return this.transaction((current) => {
        if (viewID !== undefined) {
          current.views ||= {};
          const views = (current.views[scope] ||= {});
          const incoming = draft.views[scope][viewID];
          const order = (value) =>
            value.replace(
              /(\.\d+)?Z$/,
              (_, f) => "." + (f ? f.slice(1) : "").padEnd(9, "0") + "Z",
            );
          if (!views[viewID] || order(incoming) > order(views[viewID]))
            views[viewID] = incoming;
          return { ...result, data: views };
        }
        const id = groupID || result.data.id;
        const old = before.scopes[scope]?.find((g) => g.id === id),
          value = draft.scopes[scope]?.find((g) => g.id === id);
        const groups = (current.scopes[scope] ||= []),
          live = groups.find((g) => g.id === id);
        if (!old) {
          if (live || !value) fail(409, "群设置发生冲突，请刷新后重试");
          groups.push(value);
          return { ...result, data: value };
        }
        if (!live || (live.revision || 0) !== (old.revision || 0))
          fail(409, "群设置已更新，请重新打开设置后再保存");
        for (const field of new Set([
          ...Object.keys(old),
          ...Object.keys(value),
        ])) {
          if (isDeepStrictEqual(old[field], value[field])) continue;
          if (
            !isDeepStrictEqual(live[field], old[field]) &&
            !isDeepStrictEqual(live[field], value[field])
          )
            fail(409, "群设置已更新，请重新打开设置后再保存");
          if (Object.hasOwn(value, field)) live[field] = value[field];
          else delete live[field];
        }
        return result.data?.id === id ? { ...result, data: live } : result;
      });
    });
  }
  async bindIssue(user, workspace, id, issue) {
    return this.transaction((db) => {
      const group = db.scopes[this.scopeKey(user, workspace)]?.find(
        (g) => g.id === id,
      );
      if (!group) fail(404, "群聊不存在");
      if (group.issue_id && group.issue_id !== issue)
        fail(409, "群已绑定其他 Issue");
      group.issue_id = issue;
    });
  }
  async handle({ endpoint, method, data, user, workspace, upstream }) {
    const port = multicaGroupPort(upstream);
    if (!data || typeof data !== "object" || Array.isArray(data))
      fail(400, "群设置格式无效");
    if (endpoint === "/app/groups/links" && method === "POST") {
      const links = await resolveGroupLinks(
        {
          project_ids: ids(data.project_ids ?? [], "关联项目", 10),
          squad_ids: ids(data.squad_ids ?? [], "关联小队", 10),
          agent_ids: ids(data.agent_ids ?? [], "群成员", 30),
        },
        upstream,
      );
      return { status: 200, data: links };
    }
    const action = async (db) => {
      const key = this.scopeKey(user, workspace);
      if (endpoint === "/app/project-views") {
        db.views ||= {};
        const views = (db.views[key] ||= {});
        if (method === "GET") return { status: 200, data: views };
        if (method !== "PUT") fail(405, "不支持此操作");
        const { project_id, activity_at } = data;
        if (
          typeof project_id !== "string" ||
          typeof activity_at !== "string" ||
          !/Z$/.test(activity_at) ||
          !Number.isFinite(Date.parse(activity_at))
        )
          fail(400, "查看水位无效");
        await port.project(project_id);
        const order = (value) =>
          value.replace(
            /(\.\d+)?Z$/,
            (_, fraction) =>
              "." + (fraction ? fraction.slice(1) : "").padEnd(9, "0") + "Z",
          );
        if (!views[project_id] || order(activity_at) > order(views[project_id]))
          views[project_id] = activity_at;
        return { status: 200, data: views };
      }
      const scope = (db.scopes[key] ||= []);
      const parts = endpoint.split("/").filter(Boolean);
      const id = parts[2],
        group = scope.find((g) => g.id === id);
      if (method === "GET" && !id) return { status: 200, data: scope };
      if (id && !group) fail(404, "群聊不存在");
      if (method === "DELETE" && id) {
        fail(405, "群聊仅支持归档，不能移除；聊天记录与关联信息会永久保留");
      }
      if (method === "POST" && parts[3] === "bind-resources") {
        if (group.status === "archived") fail(409, "群聊已归档，请先取消归档");
        if (data.expected_revision !== (group.revision || 0))
          fail(409, "群设置已更新，请刷新后绑定");
        group.resource_binding = await this.operation(
          JSON.stringify(["native-project", workspace, data.project_id]),
          () => bindNativeResources(group, data.project_id, upstream),
        );
        group.revision = (group.revision || 0) + 1;
        group.updated_at = new Date().toISOString();
        return { status: 200, data: group };
      }
      if (method === "GET" && parts[3] === "squads") {
        return {
          status: 200,
          data: {
            squads: await squadDetails(group.squad_ids || [], upstream),
            project_squads: group.project_squads || {},
          },
        };
      }
      if (parts.length > 3 && parts[3] !== "lane") fail(404, "群操作不存在");
      if (method === "POST" && parts[3] === "lane") {
        if (group.status === "archived") fail(409, "群聊已归档，请先取消归档");
        const agent = data.agent_id || group.captain_id;
        const project = Object.hasOwn(data, "project_id")
          ? data.project_id || null
          : group.project_ids[0] || null;
        if (
          typeof agent !== "string" ||
          (project !== null && typeof project !== "string") ||
          !group.agent_ids.includes(agent) ||
          (project && !group.project_ids.includes(project))
        )
          fail(400, "请选择群内智能体及关联项目");
        const laneKey = `${agent}:${project || ""}`;
        if (group.lanes[laneKey]) {
          try {
            const existing = await port.session(group.lanes[laneKey]);
            if (existing.status === "archived")
              fail(409, "此成员的聊天已归档，请先取消归档");
            return { status: 200, data: { session_id: group.lanes[laneKey] } };
          } catch (error) {
            if (error.status !== 404) throw error;
            delete group.lanes[laneKey];
          }
        }
        const laneTitle = `${group.title} · ${group.id.slice(0, 8)} · ${agent.slice(0, 8)} · ${project?.slice(0, 8) || "none"}`;
        // Reconcile a lost create response before creating a second session.
        const existing = await port.sessions();
        let session = existing.find(
          (s) =>
            (s.title === laneTitle ||
              s.title.endsWith(laneTitle.slice(group.title.length))) &&
            s.agent_id === agent &&
            s.project_id === project,
        );
        if (!session)
          session = await port.createSession({
            agentId: agent,
            title: laneTitle,
            projectId: project,
          });
        if (session.status === "archived")
          fail(409, "此成员的聊天已归档，请先取消归档");
        group.lanes[laneKey] = session.id;
        return { status: 200, data: { session_id: session.id } };
      }
      if ((method === "POST" && !id) || (method === "PATCH" && id)) {
        if (
          Object.hasOwn(data, "expected_revision") &&
          (!Number.isInteger(data.expected_revision) ||
            data.expected_revision !== (group?.revision || 0))
        )
          fail(409, "群设置已在其他页面更新，请重新打开设置后再保存");
        if (Object.hasOwn(data, "title") && typeof data.title !== "string")
          fail(400, "群名称格式无效");
        const title = (data.title ?? group?.title ?? "").trim();
        if (!title || title.length > 100) fail(400, "群名称需要 1–100 个字符");
        const oldMembers = groupMembers(group);
        const requested = Object.hasOwn(data, "members")
          ? parseGroupMembers(data.members)
          : null;
        const orca = (requested ?? oldMembers).filter(
          (member) => member.source === "orca",
        );
        const oldOrca = new Map(
          oldMembers
            .filter((member) => member.source === "orca")
            .map((member) => [member.key, member]),
        );
        for (const member of orca) {
          if (oldOrca.has(member.key)) {
            member.name = oldOrca.get(member.key).name;
          } else {
            if (!this.orcaGroups?.enabled(id))
              fail(403, "此群未开放 Orca Bot 成员");
            const bot = await this.orcaGroups.authorize(
              { user, workspace },
              member.native_id,
            );
            member.name = bot.name;
          }
        }
        let agentIDs = ids(
          requested
            ?.filter((member) => member.source === "multica")
            .map((member) => member.native_id) ??
            data.agent_ids ??
            group?.agent_ids ??
            [],
          "群成员",
          30,
        );
        if (agentIDs.some((agent) => agent.startsWith("orca:")))
          fail(400, "Orca Bot 必须使用群成员标识");
        const projectIDs = ids(
          data.project_ids ?? group?.project_ids ?? [],
          "关联项目",
          10,
        );
        let squadIDs = ids(
          data.squad_ids ?? group?.squad_ids ?? [],
          "关联小队",
          10,
        );
        const description = data.description ?? group?.description ?? "";
        if (typeof description !== "string" || description.length > 2000)
          fail(400, "群说明最多 2000 个字");
        const status = data.status ?? group?.status ?? "active";
        if (!["active", "archived"].includes(status)) fail(400, "群状态无效");
        if (Object.hasOwn(data, "pinned") && typeof data.pinned !== "boolean")
          fail(400, "置顶状态无效");
        if (
          Object.hasOwn(data, "share_history") &&
          typeof data.share_history !== "boolean"
        )
          fail(400, "上下文设置无效");
        let projectSquads = group?.project_squads || {};
        if (
          !group ||
          Object.hasOwn(data, "project_ids") ||
          Object.hasOwn(data, "squad_ids")
        ) {
          const links = await resolveGroupLinks(
            {
              project_ids: projectIDs,
              squad_ids: squadIDs,
              agent_ids: agentIDs,
            },
            upstream,
          );
          agentIDs = links.agent_ids;
          squadIDs = links.squad_ids;
          projectSquads = links.project_squads;
        }
        const members = [...agentIDs.map(multicaMember), ...orca];
        const captain = data.captain_id ?? group?.captain_id ?? members[0]?.key;
        if (
          !members.length ||
          members.length > 30 ||
          projectIDs.length > 10 ||
          !members.some((member) => member.key === captain)
        )
          fail(400, "请选择至少一个成员和群队长");
        // Historical groups must remain pinnable/archivable even when a member
        // or project is no longer available. Validate references when edited.
        if (
          !group ||
          requested ||
          Object.hasOwn(data, "agent_ids") ||
          Object.hasOwn(data, "captain_id")
        ) {
          const agents = await port.agents();
          if (
            agentIDs.some(
              (id) => !agents.some((a) => a.id === id && !a.archived_at),
            )
          )
            fail(400, "部分智能体不可访问，请刷新成员列表");
        }
        if (!group || Object.hasOwn(data, "project_ids")) {
          const projects = await port.projects();
          if (
            projectIDs.some((id) => !projects.projects.some((p) => p.id === id))
          )
            fail(400, "部分项目不可访问，请刷新项目列表");
        }
        if (
          Object.hasOwn(data, "automations") &&
          group &&
          data.expected_revision !== (group.revision || 0)
        )
          fail(409, "群设置已更新，请重新打开自动化设置");
        const automations = Object.hasOwn(data, "automations")
          ? await validateAutomations(
              data.automations,
              group?.automations,
              upstream,
              workspace,
            )
          : group?.automations;
        const resources = Object.hasOwn(data, "resources")
          ? await validateGroupResources(data.resources, upstream, workspace)
          : group?.resources;
        const value = {
          ...(group || {
            id: randomUUID(),
            lanes: {},
            created_at: new Date().toISOString(),
          }),
          title,
          ...(automations ? { automations } : {}),
          ...(resources ? { resources } : {}),
          resource_binding:
            group?.resource_binding &&
            projectIDs.includes(group.resource_binding.project_id) &&
            group.resource_binding.fingerprint ===
              resourceFingerprint(resources)
              ? group.resource_binding
              : null,
          description: description.trim(),
          status,
          pinned: data.pinned ?? group?.pinned ?? false,
          share_history: data.share_history ?? group?.share_history ?? true,
          revision: (group?.revision || 0) + 1,
          agent_ids: agentIDs,
          ...(requested || group?.members ? { members } : {}),
          project_ids: projectIDs,
          squad_ids: squadIDs,
          project_squads: projectSquads,
          captain_id: captain,
          updated_at: new Date().toISOString(),
        };
        if (group) Object.assign(group, value);
        else scope.push(value);
        return { status: group ? 200 : 201, data: value };
      }
      if (method === "GET" && group) return { status: 200, data: group };
      fail(405, "不支持此操作");
    };
    if (method === "GET") return this.transaction(action, false);
    return this.update(action, {
      scope: this.scopeKey(user, workspace),
      groupID: endpoint.split("/").filter(Boolean)[2],
      viewID: endpoint === "/app/project-views" ? data.project_id : undefined,
    });
  }
}
