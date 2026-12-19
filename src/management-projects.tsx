import { StatusFilter } from "./status-filter";
import { statusText } from "./status-text.ts";
import { useState } from "react";
import { Avatar, Badge, Button, Empty, Icon, SearchBox } from "./ui";
import { t as translate } from "./i18n.ts";
import { IssuesModule, useManagementRead, State } from "./management-issues";
import type { ManagementPageContext } from "./management-agents";
import type { Project } from "../contracts/management/index";
export function ProjectsModule({
  ctx,
  id,
  onCreate,
}: {
  ctx: ManagementPageContext;
  id?: string;
  onCreate?: () => void;
}) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const projects = ctx.management.projects.filter(
    (p) =>
      (!status || p.status === status) &&
      `${p.title} ${p.description || ""}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const detail = useManagementRead<Project | null>(
    ctx,
    ["project", id],
    null,
    (signal) =>
      id ? ctx.management.client.project(id, signal) : Promise.resolve(null),
  );
  if (id)
    return (
      <State
        loading={detail.loading}
        error={detail.error}
        retry={detail.reload}
      >
        {detail.data && (
          <section className="project-account">
            <header className="chat-header">
              <Avatar icon="folder" color="peach" />
              <div>
                <h2>{detail.data.title}</h2>
                <p>{detail.data.description}</p>
              </div>
            </header>
            <div className="account-scroll">
              <IssuesModule ctx={ctx} project={id} />
            </div>
          </section>
        )}
      </State>
    );
  return (
    <section className="live-module-page workspace-page page-pad">
      <header className="page-heading">
        <h1>Projects</h1>
        <div className="grow" />
        {onCreate && (
          <Button primary icon="plus" onClick={onCreate}>
            {translate("新建项目")}
          </Button>
        )}
      </header>
      <div className="catalog-controls">
        <SearchBox
          value={search}
          onChange={setSearch}
          placeholder={translate("搜索项目…")}
        />
        <StatusFilter
          items={ctx.management.projects}
          value={status}
          onChange={setStatus}
        />
      </div>
      <h2 className="section-title">
        {search || status ? translate("匹配结果（") : translate("全部项目（")}
        {projects.length}）
      </h2>
      <div className="project-live-list">
        {projects.map((p) => (
          <button
            className="live-project-card"
            key={p.id}
            onClick={() =>
              ctx.go(`/workspace/projects/${encodeURIComponent(p.id)}`)
            }
          >
            <Avatar icon="folder" color="peach" />
            <div className="grow">
              <h2>{p.title}</h2>
              <p>{p.description || translate("暂无项目描述")}</p>
              <div className="project-progress">
                <span
                  style={{
                    width: `${p.issueCount ? Math.min(100, ((p.doneCount ?? 0) / p.issueCount) * 100) : 0}%`,
                  }}
                />
              </div>
              <small>
                {p.doneCount ?? "—"} / {p.issueCount ?? "—"}{" "}
                {translate("个 Issue 已完成 ·")}{" "}
                {p.updatedAt ? new Date(p.updatedAt).toLocaleString() : ""}
              </small>
            </div>
            <Badge tone={p.status === "completed" ? "green" : "blue"}>
              {statusText[p.status] || p.status}
            </Badge>
            <Icon name="right" />
          </button>
        ))}
      </div>
      {!!ctx.management.projects.length && !projects.length && (
        <p className="list-empty" role="status">
          {translate("没有匹配结果")}
        </p>
      )}
      {!ctx.management.projects.length && (
        <Empty
          title={translate("还没有项目")}
          subtitle={translate("通过对话描述你的目标，让智能体帮你建立项目。")}
          icon="folder"
        />
      )}
    </section>
  );
}
