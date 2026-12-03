import { t as translate } from "./i18n.ts";
import { useState } from "react";
import type { AppContext } from "./live";
import { api, errorText, jsonBody, type Group } from "./api";
import { useNative } from "./use-native";
import { AgentAvatar } from "./agent-avatar";
import { Button, Icon } from "./ui";

import { reconcileSquads, type SquadDetail } from "./group-squads-model";
export type { SquadDetail } from "./group-squads-model";
export type GroupLinks = {
  squad_ids: string[];
  agent_ids: string[];
  project_squads: Record<string, string[]>;
  squads: SquadDetail[];
};
export function GroupSquads({
  ctx,
  group,
  onRefresh,
}: {
  ctx: AppContext;
  group: Group;
  onRefresh: () => Promise<unknown>;
}) {
  const [revision, setRevision] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const details = useNative<{
    squads: SquadDetail[];
    project_squads: Record<string, string[]>;
  }>(
    `/app/groups/${group.id}/squads`,
    ctx,
    { squads: [], project_squads: {} },
    revision + (group.revision || 0),
    undefined,
    reconcileSquads,
  );
  return (
    <div className="group-squad-details">
      {details.loading &&
        !details.data.squads.length &&
        !!group.squad_ids?.length && (
          <p role="status">{translate("正在读取小队信息…")}</p>
        )}
      {(details.error || error) && (
        <p className="inline-error" role="alert">
          {details.error || error}
        </p>
      )}
      {details.data.squads.map((s) => (
        <details className="squad-roster" key={s.id} open>
          <summary>
            <Icon name="users" size={18} />
            <strong>{s.name || translate("小队信息暂不可用")}</strong>
            <small>
              {s.members?.length ?? "—"} {translate("人")}
              {s.archived_at ? translate(" · 已归档") : ""}
            </small>
          </summary>
          {s.error && (
            <p role="alert">
              {s.error}
              {s.stale ? translate("；当前显示上次读取的信息。") : ""}
            </p>
          )}
          {(!s.error || s.stale) && (
            <>
              <p>
                {translate("队长：")}
                {ctx.agents.find((a) => a.id === s.leader_id)?.name ||
                  translate("不可访问的智能体")}
              </p>
              {s.description && <p>{s.description}</p>}
              <small className="squad-origin">
                {Object.entries(details.data.project_squads)
                  .filter(([, ids]) => ids.includes(s.id))
                  .map(
                    ([id]) =>
                      ctx.projects.find((p) => p.id === id)?.title ||
                      translate("关联项目"),
                  )
                  .join("、") || translate("手动关联")}
              </small>
              {s.members?.map((m) => (
                <div
                  className="squad-member"
                  key={`${m.member_type}:${m.member_id}`}
                >
                  {m.member_type === "agent" ? (
                    <AgentAvatar agentID={m.member_id} size="small" />
                  ) : (
                    <Icon name="users" size={22} />
                  )}
                  <span>
                    {m.member_type === "agent"
                      ? ctx.agents.find((a) => a.id === m.member_id)?.name ||
                        translate("不可访问的智能体")
                      : m.member_id === ctx.user.id
                        ? ctx.user.name
                        : translate("工作区成员 {0}", [
                            m.member_id.slice(0, 6),
                          ])}
                    <small>
                      {s.leader_id === m.member_id
                        ? translate("小队队长")
                        : m.role ||
                          (m.member_type === "agent"
                            ? translate("Agent 成员")
                            : translate("人类成员"))}
                    </small>
                  </span>
                  {m.member_type === "agent" && (
                    <small>
                      {group.agent_ids.includes(m.member_id)
                        ? translate("已在群内")
                        : translate("未入群")}
                    </small>
                  )}
                </div>
              ))}
              {s.instructions && (
                <details className="squad-instructions">
                  <summary>{translate("小队协作设定")}</summary>
                  <p>{s.instructions}</p>
                </details>
              )}
            </>
          )}
        </details>
      ))}
      <div className="squad-refresh-actions">
        <Button
          disabled={busy}
          icon="refresh"
          onClick={() => setRevision((v) => v + 1)}
        >
          {translate("刷新小队信息")}
        </Button>
        {!!(group.squad_ids?.length || group.project_ids.length) &&
          group.status !== "archived" && (
            <Button
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setError("");
                void api<Group>(
                  `/app/groups/${group.id}`,
                  ctx.workspace.id,
                  jsonBody(
                    {
                      squad_ids: group.squad_ids || [],
                      project_ids: group.project_ids,
                      expected_revision: group.revision || 0,
                    },
                    "PATCH",
                  ),
                )
                  .then(onRefresh)
                  .then(() => setRevision((v) => v + 1))
                  .catch((e) => setError(errorText(e)))
                  .finally(() => setBusy(false));
              }}
            >
              {translate("同步成员到群聊")}
            </Button>
          )}
      </div>
    </div>
  );
}
