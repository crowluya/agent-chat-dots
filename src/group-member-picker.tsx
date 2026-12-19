import { t as translate } from "./i18n.ts";
import { useEffect, useRef, useState } from "react";
import { AgentAvatar } from "./agent-avatar";
import { OrcaAvatar } from "./orca-identity";
import { Button, Icon, IconButton, SearchBox } from "./ui";
import {
  GROUP_MEMBER_LIMIT,
  isOrcaMemberKey,
  searchGroupAgents,
  toggleGroupMember,
  type MemberSelection,
  type GroupAgent,
} from "./group-members";

export function GroupMemberPicker({
  agents,
  workspace,
  selection,
  busy,
  mobileOpen,
  onMobileOpen,
  onChange,
}: {
  agents: GroupAgent[];
  workspace?: string;
  selection: MemberSelection;
  busy: boolean;
  mobileOpen: boolean;
  onMobileOpen: (open: boolean) => void;
  onChange: (selection: MemberSelection) => void;
}) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "multica" | "orca" | "selected">(
    "all",
  );
  const selectedOnly = filter === "selected";
  const [detailID, setDetailID] = useState("");
  const picker = useRef<HTMLDivElement>(null);
  const entry = useRef<HTMLButtonElement>(null);
  const previouslyOpen = useRef(false);
  useEffect(() => {
    if (mobileOpen) picker.current?.querySelector("input")?.focus();
    else if (previouslyOpen.current) entry.current?.focus();
    previouslyOpen.current = mobileOpen;
  }, [mobileOpen]);
  const { agentIDs, captainID } = selection;
  const available = searchGroupAgents(
    agents.filter((agent) => !agent.unavailable),
    search,
  ).filter((agent) =>
    filter === "orca"
      ? isOrcaMemberKey(agent.id)
      : filter === "multica"
        ? !isOrcaMemberKey(agent.id)
        : true,
  );
  const hasOrca = agents.some(
    (agent) => isOrcaMemberKey(agent.id) && !agent.unavailable,
  );
  const detail = agents.find((agent) => agent.id === detailID);
  const name = (id: string) =>
    agents.find((agent) => agent.id === id)?.name ||
    translate("不可访问的成员");
  const toggle = (id: string) => onChange(toggleGroupMember(selection, id));
  const avatar = (id: string, agent?: GroupAgent, small = false) =>
    isOrcaMemberKey(id) ? (
      <OrcaAvatar
        name={agent?.name || name(id)}
        bot={agent?.orca}
        workspace={workspace || ""}
      />
    ) : (
      <AgentAvatar agent={agent} agentID={id} size={small ? "small" : undefined} />
    );
  return (
    <section
      className="group-member-section"
      aria-label={translate("成员与队长")}
    >
      <div className="group-editor-heading">
        <div>
          <h3>{translate("成员与队长")}</h3>
          <p>
            {translate(
              "队长是默认接收者。每条消息指定一位成员，多人任务请分别发送。",
            )}
          </p>
        </div>
        <span className="group-member-count" role="status">
          {agentIDs.length} / {GROUP_MEMBER_LIMIT}
        </span>
      </div>
      <button
        ref={entry}
        className="group-mobile-member-entry"
        disabled={busy}
        onClick={() => onMobileOpen(true)}
      >
        <span className="group-member-summary">
          <strong>{translate("管理成员")}</strong>
          <small>
            {agentIDs.length
              ? translate("已选 {0} 位 · {1}", [
                  agentIDs.length,
                  captainID
                    ? `队长：${name(captainID)}`
                    : translate("待指定队长"),
                ])
              : translate("添加参与群聊的智能体")}
          </small>
        </span>
        <Icon name="right" />
      </button>
      <div
        ref={picker}
        className={`group-member-workspace ${mobileOpen ? "is-open" : ""} ${selectedOnly ? "show-selected" : ""}`}
      >
        <div className="group-member-toolbar">
          <label className="group-member-search">
            <span className="sr-only">
              {translate("搜索智能体名称、简介或模型")}
            </span>
            <SearchBox
              value={search}
              onChange={setSearch}
              placeholder={translate("搜索名称、简介或模型…")}
            />
          </label>
          <div
            className="group-member-filters"
            aria-label={translate("成员筛选")}
          >
            <button
              aria-pressed={filter === "all"}
              onClick={() => setFilter("all")}
            >
              {translate("全部")}
            </button>
            {hasOrca && (
              <>
                <button
                  aria-pressed={filter === "multica"}
                  onClick={() => setFilter("multica")}
                >
                  Multica
                </button>
                <button
                  aria-pressed={filter === "orca"}
                  onClick={() => setFilter("orca")}
                >
                  Orca Bot
                </button>
              </>
            )}
            <button
              aria-pressed={selectedOnly}
              onClick={() => setFilter("selected")}
            >
              {translate("已选")}
              {agentIDs.length}
            </button>
          </div>
        </div>
        <div className="group-member-columns">
          <div
            className="group-member-directory"
            aria-label={translate("可选智能体")}
          >
            {available.map((agent) => {
              const checked = agentIDs.includes(agent.id);
              const disabled =
                busy || (!checked && agentIDs.length >= GROUP_MEMBER_LIMIT);
              return (
                <div
                  className={`group-agent-option ${checked ? "is-selected" : ""}`}
                  key={agent.id}
                >
                  <label className="group-agent-choice">
                    {avatar(agent.id, agent)}
                    <span className="group-agent-copy">
                      <strong title={agent.name}>{agent.name}</strong>
                      <small>
                        {[
                          agent.model || (hasOrca ? "Multica" : ""),
                          agent.status === "paused"
                            ? translate("已暂停")
                            : agent.description ||
                              (isOrcaMemberKey(agent.id)
                                ? ""
                                : translate("暂无简介")),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </small>
                    </span>
                    <input
                      type="checkbox"
                      aria-label={translate("选择{0}", [agent.name])}
                      checked={checked}
                      disabled={disabled}
                      onChange={() => toggle(agent.id)}
                    />
                  </label>
                  <IconButton
                    icon="info"
                    title={translate("查看{0}简介", [agent.name])}
                    onClick={() =>
                      setDetailID(detailID === agent.id ? "" : agent.id)
                    }
                  />
                </div>
              );
            })}
            {!available.length && (
              <p className="list-empty">
                {search.trim()
                  ? translate("没有匹配的智能体，试试其他关键词。")
                  : translate("暂无可用智能体。")}
              </p>
            )}
          </div>
          <aside
            className="group-member-roster"
            aria-label={translate("已选成员与队长")}
          >
            <h4>
              {translate("已选成员")}
              <span>{agentIDs.length}</span>
            </h4>
            {!agentIDs.length && (
              <p className="list-empty">{translate("从列表中选择智能体。")}</p>
            )}
            {!!agentIDs.length && !captainID && (
              <p className="group-captain-warning" role="status">
                {translate("请指定一位队长后保存。")}
              </p>
            )}
            {agentIDs
              .filter(
                (id) =>
                  !search.trim() ||
                  searchGroupAgents(
                    agents.filter((a) => a.id === id),
                    search,
                  ).length,
              )
              .map((id) => (
                <div className="group-roster-member" key={id}>
                  <div className="group-roster-identity">
                    {avatar(
                      id,
                      agents.find((agent) => agent.id === id),
                      true,
                    )}
                    <strong title={name(id)}>{name(id)}</strong>
                    {agents.find((agent) => agent.id === id)?.unavailable && (
                      <small>{translate("不可访问")}</small>
                    )}
                    <IconButton
                      icon="x"
                      title={translate("移除{0}", [name(id)])}
                      disabled={busy}
                      onClick={() => toggle(id)}
                    />
                  </div>
                  {captainID === id ? (
                    <span className="group-captain-badge">
                      {translate("队长")}
                    </span>
                  ) : (
                    <button
                      className="group-set-captain"
                      aria-label={translate("将{0}设为队长", [name(id)])}
                      disabled={busy}
                      onClick={() => onChange({ agentIDs, captainID: id })}
                    >
                      {translate("设为队长")}
                    </button>
                  )}
                </div>
              ))}
            {!!agentIDs.length &&
              search.trim() &&
              !agentIDs.some((id) => available.some((a) => a.id === id)) && (
                <p className="list-empty">
                  {translate("已选成员中没有匹配项。")}
                </p>
              )}
          </aside>
        </div>
        {detail && (
          <section
            className="group-agent-detail"
            aria-label={translate("{0}简介", [detail.name])}
          >
            <div>
              <strong>{detail.name}</strong>
              <IconButton
                icon="x"
                title={translate("关闭智能体简介")}
                onClick={() => setDetailID("")}
              />
            </div>
            {detail.model && (
              <small>
                {translate("模型：")}
                {detail.model}
              </small>
            )}
            <p>{detail.description || translate("暂无简介")}</p>
          </section>
        )}
        {agentIDs.length >= GROUP_MEMBER_LIMIT && (
          <p className="group-member-limit" role="status">
            {translate("已达")}
            {GROUP_MEMBER_LIMIT} {translate("位成员上限，可先移除成员再添加。")}
          </p>
        )}
        <div className="group-member-mobile-done">
          <Button primary onClick={() => onMobileOpen(false)}>
            {translate("完成 · 已选")}
            {agentIDs.length} {translate("位")}
          </Button>
          <small>{translate("返回群设置后统一保存")}</small>
        </div>
      </div>
    </section>
  );
}
