import React, {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type SetStateAction,
} from "react";
import { createRoot } from "react-dom/client";
import {
  Avatar,
  Badge,
  Button,
  Card,
  Empty,
  Icon,
  IconButton,
  Modal,
  RobotIllustration,
  SearchBox,
} from "./ui";
import {
  automations,
  directMessages,
  groupMessages,
  initialAgents,
  initialIssues,
  projects,
  skills,
  statusLabels,
  statuses,
  tools,
  type Agent,
  type Issue,
  type Message,
} from "./data";
import "./styles.css";
import { baseTokens, usageCsv, usageFactor, usageRows } from "./usage";
function useStored<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(`acs-prototype-v1:${key}`);
      return raw ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(`acs-prototype-v1:${key}`, JSON.stringify(value));
    } catch {
      /* Browsers may disable storage for downloaded files. State remains usable in memory. */
    }
  }, [key, value]);
  return [value, setValue] as const;
}
function useRoute() {
  const [path, setPath] = useState(
    () => location.hash.slice(1) || "/chat/groups/fruit",
  );
  useEffect(() => {
    const h = () => setPath(location.hash.slice(1) || "/chat/groups/fruit");
    window.addEventListener("hashchange", h);
    return () => window.removeEventListener("hashchange", h);
  }, []);
  return [
    path,
    (p: string) => {
      location.hash = p;
    },
  ] as const;
}
const nav = [
  ["chat", "Chat", "chat"],
  ["agents", "智能体", "bot"],
  ["tools", "工具", "plug"],
  ["workspace", "工作台", "workspace"],
  ["runtimes", "运行时", "runtime"],
  ["statistics", "统计", "chart"],
];
type DialogState = { kind: string; title: string; id?: string } | null;
type ChatInfo = {
  id: string;
  title: string;
  icon: string;
  color: string;
  summary: string;
  time: string;
  count?: number;
};
const initialChats: ChatInfo[] = [
  {
    id: "group-fruit",
    title: "Demo Studio 开发协作群",
    icon: "users",
    color: "teal",
    summary: "测试助手：已完成冒烟测试，3 个…",
    time: "10:24",
    count: 3,
  },
  {
    id: "product",
    title: "产品经理-林溪",
    icon: "bot",
    color: "pink",
    summary: "这个方案我觉得可以，辛苦了！",
    time: "09:56",
    count: 2,
  },
  {
    id: "frontend",
    title: "前端开发助手",
    icon: "bot",
    color: "blue",
    summary: "我已完成首页 Hero 区域的优化…",
    time: "09:42",
    count: 1,
  },
  {
    id: "design",
    title: "设计助手",
    icon: "palette",
    color: "purple",
    summary: "已生成 3 张新页面设计图",
    time: "昨天",
  },
  {
    id: "projects",
    title: "项目号",
    icon: "file",
    color: "solid-blue",
    summary: "[Issue #128] 已开始执行：优化…",
    time: "10:12",
    count: 1,
  },
  {
    id: "automations",
    title: "自动化号",
    icon: "bot",
    color: "blue",
    summary: "定时任务执行完成：每日构建成…",
    time: "09:20",
    count: 2,
  },
  {
    id: "tasks",
    title: "任务号",
    icon: "file",
    color: "green",
    summary: "你有 2 个任务待处理",
    time: "08:15",
    count: 2,
  },
  {
    id: "test",
    title: "测试助手",
    icon: "bot",
    color: "pink",
    summary: "回归测试报告已生成",
    time: "昨天",
  },
  {
    id: "ops",
    title: "运维助手",
    icon: "bot",
    color: "blue",
    summary: "生产环境监控一切正常",
    time: "3月6日",
  },
  {
    id: "group-team",
    title: "小队讨论群",
    icon: "users",
    color: "purple",
    summary: "张三：下周的迭代计划已更新",
    time: "3月4日",
  },
];
export function PrototypeApp() {
  const [path, go] = useRoute();
  const route = path.split("/").filter(Boolean);
  const module = route[0];
  const [agents, setAgents] = useStored("agents", initialAgents);
  const [issues, setIssues] = useStored("issues", initialIssues);
  const [chats, setChats] = useStored("chats", initialChats);
  const [messages, setMessages] = useStored<Record<string, Message[]>>(
    "messages",
    {},
  );
  type GroupConfig = { members: string[]; projects: string[]; captain: string };
  const defaultGroup: GroupConfig = {
    members: ["frontend", "test", "product", "design"],
    projects: ["fruit"],
    captain: "frontend",
  };
  const [groups, setGroups] = useStored<Record<string, GroupConfig>>("groups", {
    fruit: defaultGroup,
    team: { members: ["test", "review"], projects: ["godot"], captain: "test" },
  });
  const groupId = route[1] === "groups" ? route[2] : "fruit";
  const group = groups[groupId] || defaultGroup;
  const groupAgents = group.members,
    groupProjects = group.projects,
    captain = group.captain;
  const updateGroup = <K extends keyof GroupConfig>(
    key: K,
    change: SetStateAction<GroupConfig[K]>,
  ) =>
    setGroups((all) => {
      const current = all[groupId] || defaultGroup;
      const next =
        typeof change === "function"
          ? (change as (v: GroupConfig[K]) => GroupConfig[K])(current[key])
          : change;
      return { ...all, [groupId]: { ...current, [key]: next } };
    });
  const setGroupAgents = (change: SetStateAction<string[]>) =>
    updateGroup("members", change);
  const setGroupProjects = (change: SetStateAction<string[]>) =>
    updateGroup("projects", change);
  const setCaptain = (change: SetStateAction<string>) =>
    updateGroup("captain", change);
  const [toolDrafts, setToolDrafts] = useStored<
    Record<
      string,
      { name: string; url: string; ref: string; transport: string }
    >
  >("tool-drafts", {});
  const [skillDrafts, setSkillDrafts] = useStored<Record<string, string>>(
    "skill-drafts",
    {},
  );
  const [deliverySources, setDeliverySources] = useStored(
    "delivery-sources",
    automations.map((a) => a.id),
  );
  const pendingDraft = useRef<string | null>(null);
  const [bindings, setBindings] = useStored<Record<string, boolean>>(
    "bindings",
    { github: true, playwright: true, "playwright-cli": true },
  );
  const [preferences, setPreferences] = useStored("preferences", {
    compact: false,
    enterSend: true,
    theme: "wechat",
  });
  const [search, setSearch] = useState("");
  useEffect(() => {
    document.documentElement.dataset.theme = preferences.theme;
  }, [preferences.theme]);
  const [drawer, setDrawer] = useState(() => window.innerWidth > 760);
  const [mobileSidebar, setMobileSidebar] = useState(false);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [toast, setToast] = useState("");
  const toastRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [previewState, setPreviewState] = useState("normal");
  const [filter, setFilter] = useState("all");
  const [tab, setTab] = useState("mcp");
  const [range, setRange] = useState("30");
  const [period, setPeriod] = useState("day");
  const [draft, setDraft] = useState("");
  const [pendingFiles, setPendingFiles] = useState<string[]>([]);
  const uploadRef = useRef<HTMLInputElement>(null);
  const conversationEnd = useRef<HTMLDivElement>(null);
  const [issueComment, setIssueComment] = useState("");
  const notify = (text: string) => {
    setToast(text);
    if (toastRef.current) clearTimeout(toastRef.current);
    toastRef.current = setTimeout(() => setToast(""), 3600);
  };
  useEffect(
    () => () => {
      if (toastRef.current) clearTimeout(toastRef.current);
    },
    [],
  );
  useEffect(() => {
    setSearch("");
    setMobileSidebar(false);
    setFilter("all");
    setPreviewState("normal");
    setTab("mcp");
    setDraft(pendingDraft.current || "");
    pendingDraft.current = null;
    setPendingFiles([]);
    setDialog(null);
  }, [path]);
  const currentAgent = agents.find((a) => a.id === route[1]);
  const selectedProject = projects.find((p) => p.id === route[3]);
  const isGroup = route[1] === "groups";
  const chatKey = `${route[1]}/${route[2] || ""}`;
  const activeChatId =
    route[1] === "system" ? route[2] : isGroup ? `group-${route[2]}` : route[2];
  const selectedChat = chats.find((c) => c.id === activeChatId);
  const chatAgent = agents.find((a) => a.id === route[2]) || agents[2];
  const bindingOwner = currentAgent?.id || dialog?.id || "frontend";
  const isBound = (tool: string) =>
    bindings[`${bindingOwner}:${tool}`] ?? bindings[tool] ?? false;
  const toggleBinding = (tool: string) =>
    setBindings((values) => {
      const key = `${bindingOwner}:${tool}`;
      return { ...values, [key]: !(values[key] ?? values[tool] ?? false) };
    });
  const openChat = (id: string) => {
    if (["projects", "automations", "tasks"].includes(id))
      go(`/chat/system/${id}`);
    else if (id.startsWith("group-")) go(`/chat/groups/${id.slice(6)}`);
    else go(`/chat/direct/${id}`);
    setChats((cs) => {
      const existing = cs.map((c) => (c.id === id ? { ...c, count: 0 } : c));
      const agent = agents.find((a) => a.id === id);
      return agent && !existing.some((c) => c.id === id)
        ? [
            ...existing,
            {
              id,
              title: agent.name,
              icon: agent.icon,
              color: agent.color,
              summary: "新的演示会话",
              time: "现在",
            },
          ]
        : existing;
    });
  };
  const openIssue = (id: string) => {
    setIssueComment("");
    setDialog({ kind: "issue", title: `Issue #${id}`, id });
  };
  const updateIssue = (id: string, patch: Partial<Issue>) =>
    setIssues((xs) => xs.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  const demoAction = (title: string, id?: string) =>
    setDialog({ kind: "detail", title, id });
  const matches = (text: string) =>
    text.toLocaleLowerCase().includes(search.toLocaleLowerCase());
  function sendMessage() {
    if (!draft.trim() && !pendingFiles.length) return;
    const newMessage: Message = {
      id: crypto.randomUUID(),
      author: "me",
      text: draft.trim(),
      time: new Date().toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
      }),
      ...(pendingFiles.length
        ? { kind: "file" as const, fileName: pendingFiles.join("、") }
        : {}),
    };
    setMessages((prev) => ({
      ...prev,
      [chatKey]: [
        ...(prev[chatKey] ||
          (isGroup && route[2] === "fruit"
            ? groupMessages
            : route[1] === "direct" && route[2] === "frontend"
              ? directMessages
              : [])),
        newMessage,
      ],
    }));
    setChats((cs) =>
      cs.map((c) =>
        c.id === activeChatId
          ? {
              ...c,
              summary: draft.trim() || pendingFiles.join("、"),
              time: newMessage.time,
            }
          : c,
      ),
    );
    setDraft("");
    setPendingFiles([]);
    notify("已保存到本地演示会话，未发送给真实 Agent");
    requestAnimationFrame(() =>
      conversationEnd.current?.scrollIntoView({
        behavior: "smooth",
        block: "end",
      }),
    );
  }
  function renderSidebar() {
    if (module === "chat") {
      if (route[1] === "system" && route[2] === "projects")
        return (
          <aside className="secondary project-sidebar">
            <div className="search-row">
              <SearchBox
                value={search}
                onChange={setSearch}
                placeholder="搜索项目…"
              />
              <IconButton
                icon="plus"
                title="关联项目"
                onClick={() =>
                  setDialog({ kind: "project-select", title: "关联项目" })
                }
              />
            </div>
            <button
              className="back-title"
              onClick={() => go("/chat/groups/fruit")}
            >
              <Icon name="left" />
              项目号
            </button>
            <div className="sidebar-scroll">
              {projects
                .filter((p) => matches(p.name))
                .map((p) => (
                  <button
                    className={`conversation ${selectedProject?.id === p.id ? "active" : ""}`}
                    key={p.id}
                    onClick={() => go(`/chat/system/projects/${p.id}`)}
                  >
                    <Avatar icon={p.icon} color={p.color} />
                    <div className="row-text">
                      <strong>{p.name}</strong>
                      <span>{p.update}</span>
                    </div>
                    <div className="row-meta">
                      <small>10:24</small>
                      {issues.some(
                        (i) => i.project === p.id && i.status === "in_review",
                      ) && (
                        <b className="count">
                          {
                            issues.filter(
                              (i) =>
                                i.project === p.id && i.status === "in_review",
                            ).length
                          }
                        </b>
                      )}
                      <i className="new-dot" title="有新动态" />
                    </div>
                  </button>
                ))}
              {!projects.some((p) => matches(p.name)) && (
                <p className="list-empty">没有匹配的项目</p>
              )}
            </div>
          </aside>
        );
      return (
        <aside className="secondary chat-sidebar">
          <div className="sidebar-heading">
            <h1>Chat</h1>
          </div>
          <div className="search-row">
            <SearchBox
              value={search}
              onChange={setSearch}
              placeholder="搜索会话、智能体…"
            />
            <IconButton
              icon="plus"
              title="新建会话"
              onClick={() => setDialog({ kind: "new-chat", title: "新建会话" })}
            />
          </div>
          <div className="sidebar-scroll">
            {chats
              .filter((c) => matches(c.title))
              .map((c) => (
                <button
                  key={c.id}
                  className={`conversation ${activeChatId === c.id ? "active" : ""}`}
                  onClick={() => openChat(c.id)}
                >
                  <Avatar icon={c.icon} color={c.color} />
                  <div className="row-text">
                    <strong>{c.title}</strong>
                    <span>{c.summary}</span>
                  </div>
                  <div className="row-meta">
                    <small>{c.time}</small>
                    {!!c.count && <b className="count">{c.count}</b>}
                  </div>
                </button>
              ))}
            {!chats.some((c) => matches(c.title)) && (
              <p className="list-empty">没有匹配的会话</p>
            )}
          </div>
        </aside>
      );
    }
    if (module === "agents")
      return (
        <aside className="secondary agent-sidebar">
          <div className="sidebar-heading">
            <h1>智能体</h1>
            <Button
              primary
              icon="plus"
              onClick={() =>
                setDialog({ kind: "agent-edit", title: "新建智能体" })
              }
            >
              新建智能体
            </Button>
          </div>
          <div className="sidebar-search">
            <SearchBox
              value={search}
              onChange={setSearch}
              placeholder="搜索智能体名称、描述或标签…"
            />
          </div>
          <div className="sidebar-scroll agent-groups">
            {[
              "通用智能体",
              "开发智能体",
              "测试智能体",
              "运营智能体",
              "SEO 智能体",
            ].map((group, index) => {
              const groupItems = agents.filter(
                (a) => a.group === group && matches(a.name + a.desc),
              );
              return groupItems.length ? (
                <details
                  key={group}
                  open={
                    index < 3 ||
                    !!search ||
                    groupItems.some((a) => a.id === currentAgent?.id)
                  }
                >
                  <summary>
                    {group}（{groupItems.length}）
                  </summary>
                  {groupItems.map((a) => (
                    <div
                      key={a.id}
                      className={`agent-list-row ${currentAgent?.id === a.id ? "active" : ""}`}
                    >
                      <button
                        className="agent-select"
                        onClick={() => go(`/agents/${a.id}`)}
                      >
                        <Avatar icon={a.icon} color={a.color} />
                        <div className="row-text">
                          <strong>{a.name}</strong>
                          <span>{a.desc}</span>
                        </div>
                        <span className={`online ${a.online ? "" : "offline"}`}>
                          {a.online ? "在线" : "离线"}
                        </span>
                      </button>
                      <IconButton
                        icon="more"
                        title={`${a.name}更多操作`}
                        onClick={() =>
                          setDialog({
                            kind: "agent-menu",
                            title: a.name,
                            id: a.id,
                          })
                        }
                      />
                    </div>
                  ))}
                </details>
              ) : null;
            })}
            {!agents.some((a) => matches(a.name + a.desc)) && (
              <p className="list-empty">没有匹配的智能体</p>
            )}
          </div>
        </aside>
      );
    const configs: Record<string, { title: string; items: string[][] }> = {
      tools: {
        title: "工具",
        items: [
          ["mcp", "MCP", "box", String(tools.length)],
          ["skills", "Skills", "layers", String(skills.length)],
        ],
      },
      workspace: {
        title: "",
        items: [
          ["projects", "Projects", "folder"],
          ["automations", "Autopilots", "zap"],
          ["issues", "Issues", "alert"],
        ],
      },
      statistics: {
        title: "统计",
        items: [
          ["usage", "Token 用量", "database"],
          ["quota", "额度 / 重置", "clock"],
        ],
      },
    };
    if (module === "runtimes")
      return (
        <aside className="secondary runtime-sidebar">
          <SearchBox
            value={search}
            onChange={setSearch}
            placeholder="搜索电脑、运行时…"
          />
          <h2>
            运行时 <small>只读</small>
          </h2>
          {[
            [
              "Mac Studio",
              "Claude",
              "Codex",
              "DeepSeek Harness",
              "Hermes",
              "Kimi",
              "OpenCode",
            ],
            ["Office PC", "Playwright Runner", "Crawler Node"],
            ["Cloud VM-1", "Video Generator", "API Worker"],
          ].map(([device, ...runtimes]) => (
            <details key={device} open>
              <summary>
                <Icon name="runtime" />
                <span className="online" />
                {device}
                <small>{runtimes.length}</small>
              </summary>
              {runtimes
                .filter((x) => matches(x + device))
                .map((r, i) => (
                  <button
                    className={`runtime-row ${(route[1] || "Claude") === r ? "active" : ""}`}
                    key={r}
                    onClick={() => go(`/runtimes/${r}`)}
                  >
                    <Icon name="right" size={15} />
                    <Avatar
                      icon={i === 0 ? "sun" : "terminal"}
                      color={i === 0 ? "peach" : "slate"}
                      size="small"
                    />
                    <span className="online" />
                    {r}
                  </button>
                ))}
            </details>
          ))}
        </aside>
      );
    const cfg = configs[module];
    if (!cfg) return null;
    return (
      <aside className={`secondary menu-sidebar ${module}-sidebar`}>
        {cfg.title && <h1>{cfg.title}</h1>}
        <SearchBox
          value={search}
          onChange={setSearch}
          placeholder={module === "tools" ? "搜索工具、MCP 或功能" : "搜索…"}
        />
        {cfg.items.map(([id, title, icon, count]) => (
          <button
            className={`menu-item ${route[1] === id ? "active" : ""}`}
            key={id}
            onClick={() => go(`/${module}/${id}`)}
          >
            <Icon name={icon} size={25} />
            {title}
            {count && <small>{count}</small>}
          </button>
        ))}
      </aside>
    );
  }
  function renderMessage(m: Message, index: number) {
    const sender = agents.find((a) => a.id === m.author);
    const mine = m.author === "me";
    return (
      <div
        className={`message ${mine ? "mine" : ""} ${index === 0 && isGroup ? "first-group" : ""}`}
        key={m.id}
      >
        <Avatar
          icon={
            mine ? "users" : m.author === "projects" ? "file" : sender?.icon
          }
          color={
            mine
              ? "slate"
              : m.author === "projects"
                ? "solid-blue"
                : sender?.color
          }
          size="small"
          name={mine ? "我" : undefined}
        />
        <div className="message-body">
          <div className="message-author">
            {mine
              ? "我"
              : m.author === "projects"
                ? "项目号"
                : sender?.name || "前端开发助手"}{" "}
            <time>{m.time}</time>
          </div>
          <div className={`bubble ${m.kind === "issue" ? "issue-bubble" : ""}`}>
            <div className="message-text">{m.text}</div>
            {m.kind === "file" && (
              <button
                className="file-card"
                onClick={() => demoAction(m.fileName || "演示附件", "file")}
              >
                <Avatar icon="file" color="blue" size="small" />
                <span>
                  <strong>{m.fileName}</strong>
                  <small>演示附件 · 仅预览文件卡片</small>
                </span>
                <Icon name="download" size={18} />
              </button>
            )}
            {m.kind === "tool" && (
              <button
                className="tool-receipt"
                onClick={() => demoAction("工具调用详情", "tool")}
              >
                <Badge>✓</Badge>
                <span>
                  <strong>已读取 Figma 文件</strong>
                  <small>
                    解析出 12 个页面，提取了 8 个设计标注和 24 个资源文件
                  </small>
                </span>
                <Icon name="right" />
              </button>
            )}
            {m.kind === "pr" && (
              <div className="pr-preview">
                <div className="flex">
                  <Icon name="github" size={28} />
                  <strong>feat: 优化首页 Hero 区域的视觉与交互效果</strong>
                  <Badge>已创建</Badge>
                </div>
                <p>
                  根据 Figma 设计稿实现新的 Hero
                  区域，包含背景动效、滚动交互和响应式适配。
                </p>
                <div className="code-stats">
                  <span>+ 28</span>
                  <span>− 6</span>
                  <small>4 个文件　⌁ feature/hero-redesign</small>
                </div>
                <div className="flex">
                  <Button onClick={() => demoAction("Pull Request #256", "pr")}>
                    查看 PR #256
                  </Button>
                  <Button
                    icon="external"
                    onClick={() => demoAction("页面预览", "pr")}
                  >
                    在浏览器中预览
                  </Button>
                </div>
              </div>
            )}
            {m.kind === "issue" && (
              <>
                <button
                  className="inline-link"
                  onClick={() => openIssue("1024")}
                >
                  Issue #128
                </button>
                <dl className="compact-dl">
                  <dt>项目</dt>
                  <dd>Demo Studio 网站重构</dd>
                  <dt>执行智能体</dt>
                  <dd>前端开发助手</dd>
                  <dt>状态</dt>
                  <dd>
                    <Badge tone="blue">执行中</Badge>
                  </dd>
                  <dt>当前运行</dt>
                  <dd>Run #20250308–1032 · 代码生成中…</dd>
                </dl>
                <div className="flex">
                  <Button onClick={() => openIssue("1024")}>查看进度</Button>
                  <Button onClick={() => demoAction("执行日志", "run")}>
                    查看日志
                  </Button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }
  function renderChatDrawer() {
    return (
      <aside className="chat-drawer">
        <div className="drawer-title">
          <h2>{isGroup ? "群设置" : "智能体信息"}</h2>
          <IconButton
            icon="x"
            title="关闭详情"
            onClick={() => setDrawer(false)}
          />
        </div>
        {isGroup ? (
          <>
            <div className="drawer-section">
              <div className="section-heading">
                <h3>智能体（{groupAgents.length}）</h3>
                <button
                  className="text-button"
                  onClick={() =>
                    setDialog({ kind: "members", title: "管理群智能体" })
                  }
                >
                  ＋ 添加
                </button>
              </div>
              {groupAgents.map((id) => {
                const a = agents.find((x) => x.id === id);
                return (
                  a && (
                    <div className="member" key={id}>
                      <Avatar icon={a.icon} color={a.color} size="small" />
                      <div>
                        <strong>{a.name}</strong>
                        <small>{a.role}</small>
                      </div>
                      <IconButton
                        icon="more"
                        title={`${a.name}群内设置`}
                        onClick={() =>
                          setDialog({ kind: "member-menu", title: a.name, id })
                        }
                      />
                    </div>
                  )
                );
              })}
              <div className="captain-line">
                <Icon name="shield" size={16} />
                队长：{agents.find((a) => a.id === captain)?.name}
              </div>
            </div>
            <div className="drawer-section">
              <div className="section-heading">
                <h3>小队（2）</h3>
                <button
                  className="text-button"
                  onClick={() =>
                    setDialog({ kind: "squads", title: "群内小队" })
                  }
                >
                  ＋ 添加
                </button>
              </div>
              {["前端小队", "测试小队"].map((name) => (
                <button
                  className="member full-button"
                  key={name}
                  onClick={() => setDialog({ kind: "squads", title: name })}
                >
                  <Avatar icon="users" color="blue" size="small" />
                  <div>
                    <strong>{name}</strong>
                    <small>2 名成员 · 群内协作</small>
                  </div>
                  <Icon name="right" size={15} />
                </button>
              ))}
            </div>
            <div className="drawer-section">
              <div className="section-heading">
                <h3>关联项目（{groupProjects.length}）</h3>
                <button
                  className="text-button"
                  onClick={() =>
                    setDialog({ kind: "project-select", title: "关联项目" })
                  }
                >
                  ＋ 关联项目
                </button>
              </div>
              {groupProjects.map((id) => {
                const p = projects.find((x) => x.id === id)!;
                return (
                  <button
                    className="context-row"
                    key={id}
                    onClick={() => go(`/chat/system/projects/${id}`)}
                  >
                    <Avatar icon={p.icon} color={p.color} size="small" />
                    <span>
                      <strong>{p.full}</strong>
                      <small>
                        <a>进行中</a> · 2025.03.01 – 2025.05.30
                      </small>
                    </span>
                    <Icon name="right" size={16} />
                  </button>
                );
              })}
            </div>
            <div className="drawer-section">
              <div className="section-heading">
                <h3>关联资源</h3>
                <button
                  className="text-button"
                  onClick={() => demoAction("关联资源", "resources")}
                >
                  ＋ 关联资源
                </button>
              </div>
              <div className="resource-tree">
                <details open>
                  <summary>
                    <Icon name="folder" size={15} />
                    Demo Studio 网站重构
                  </summary>
                  <details open>
                    <summary>
                      <Icon name="github" size={16} />
                      GitHub 仓库
                    </summary>
                    <button
                      onClick={() => demoAction("GitHub 仓库", "resources")}
                    >
                      github.com/example/web <Icon name="external" size={13} />
                    </button>
                  </details>
                  <details open>
                    <summary>
                      <Icon name="runtime" size={16} />
                      开发机器
                    </summary>
                    <p>
                      Mac Studio（本地开发）
                      <small>Runtime: Node.js 20 / pnpm 9</small>
                    </p>
                    <p>Windows PC（测试环境）</p>
                  </details>
                  <details open>
                    <summary>
                      <Icon name="shield" size={16} />
                      凭证配置
                    </summary>
                    <p>
                      GitHub PAT <Badge tone="gray">安全引用</Badge>
                    </p>
                    <p>
                      Vercel Token <Badge tone="gray">安全引用</Badge>
                    </p>
                  </details>
                  <details>
                    <summary>MCP（1）</summary>
                    <button onClick={() => go("/tools/mcp/github")}>
                      GitHub MCP
                    </button>
                  </details>
                  <details>
                    <summary>Skills（3）</summary>
                    <button onClick={() => go("/tools/skills/playwright-cli")}>
                      Playwright CLI
                    </button>
                  </details>
                  <details>
                    <summary>项目文件（12）</summary>
                    <p>README.md · package.json</p>
                  </details>
                </details>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="drawer-profile">
              <Avatar
                icon={chatAgent.icon}
                color={chatAgent.color}
                size="large"
              />
              <div>
                <h3>{chatAgent.name}</h3>
                <span className="online">在线</span>
                <p>{chatAgent.role}</p>
              </div>
            </div>
            <div className="drawer-section">
              <h3>角色</h3>
              <p>
                专注于前端开发的 AI
                智能体，能够根据产品需求和设计稿快速实现高质量的前端代码，支持组件开发、页面搭建、交互实现和调试优化。
              </p>
              <h3>擅长</h3>
              {[
                "将设计稿转化为高质量前端代码",
                "实现复杂的交互动效与响应式布局",
                "代码调试、性能优化与问题定位",
                "提交 PR 与评审协作",
              ].map((s) => (
                <p className="check-line" key={s}>
                  <Icon name="check" size={17} />
                  {s}
                </p>
              ))}
            </div>
            <div className="drawer-section">
              <h3>可调用工具</h3>
              {[
                ...tools.slice(0, 2),
                {
                  id: "browser",
                  icon: "browser",
                  color: "blue",
                  name: "浏览器",
                  desc: "页面预览、调试与性能分析",
                },
                {
                  id: "terminal",
                  icon: "terminal",
                  color: "slate",
                  name: "本地终端",
                  desc: "运行构建命令、安装依赖、调试服务",
                },
              ].map((t) => (
                <button
                  className="tool-row"
                  key={t.id}
                  onClick={() =>
                    go(
                      `/tools/mcp/${tools.some((x) => x.id === t.id) ? t.id : "playwright"}`,
                    )
                  }
                >
                  <Avatar icon={t.icon} color={t.color} size="small" />
                  <div>
                    <strong>{t.name}</strong>
                    <small>{t.desc}</small>
                  </div>
                  <span className="green-text">已连接</span>
                  <Icon name="right" size={15} />
                </button>
              ))}
            </div>
            <div className="drawer-section">
              <h3>当前上下文</h3>
              <button
                className="context-row"
                onClick={() => go("/chat/system/projects/fruit")}
              >
                <Avatar icon="apple" color="peach" size="small" />
                <span>
                  <strong>Demo Studio 网站重构</strong>
                  <small>前端重构 · 2025.03.01 – 2025.05.30</small>
                </span>
                <Icon name="right" size={15} />
              </button>
              <button className="context-row" onClick={() => openIssue("1024")}>
                <Avatar icon="file" color="blue" size="small" />
                <span>
                  <a>Issue #128</a>
                  <strong>优化首页加载速度，提升 LCP 性能</strong>
                </span>
                <Icon name="right" size={15} />
              </button>
            </div>
          </>
        )}
      </aside>
    );
  }
  function renderChat() {
    if (route[1] === "system") return renderSystem();
    return (
      <div className={`chat-layout ${drawer ? "with-drawer" : ""}`}>
        <section className="chat-main">
          <header className="chat-header">
            <Avatar
              icon={isGroup ? "users" : chatAgent.icon}
              color={isGroup ? "teal" : chatAgent.color}
            />
            <div>
              <h2>
                {selectedChat?.title || chatAgent.name}
                {!isGroup && (
                  <span
                    className={`online ${chatAgent.online ? "" : "offline"}`}
                  >
                    {chatAgent.online ? "在线" : "离线"}
                  </span>
                )}
              </h2>
              <p>
                {isGroup
                  ? `${groupAgents.length + 2} 名成员　|　关联项目：${groupProjects.map((id) => projects.find((p) => p.id === id)?.name).join("、")}`
                  : chatAgent.role}
              </p>
            </div>
            <div className="header-actions">
              <IconButton
                icon="search"
                title="查找会话成员"
                onClick={() =>
                  setDialog({ kind: "members", title: "查找会话成员" })
                }
              />
              <IconButton
                icon="more"
                title="会话更多操作"
                onClick={() =>
                  setDialog({ kind: "chat-menu", title: "会话设置" })
                }
              />
              <Button
                icon={isGroup ? "settings" : "info"}
                onClick={() => setDrawer(!drawer)}
              >
                {isGroup ? "群设置" : undefined}
              </Button>
            </div>
          </header>
          <div className="messages">
            {(
              messages[chatKey] ||
              (isGroup && route[2] === "fruit"
                ? groupMessages
                : route[1] === "direct" && route[2] === "frontend"
                  ? directMessages
                  : [])
            ).map(renderMessage)}
            <div ref={conversationEnd} />
          </div>
          <div className="composer-wrap">
            {pendingFiles.length > 0 && (
              <div className="pending-files">
                {pendingFiles.map((name) => (
                  <span key={name}>
                    <Icon name="paperclip" size={14} />
                    {name}
                    <IconButton
                      icon="x"
                      title={`移除${name}`}
                      onClick={() =>
                        setPendingFiles((xs) => xs.filter((x) => x !== name))
                      }
                    />
                  </span>
                ))}
              </div>
            )}
            <div className="composer">
              <div className="composer-tools">
                <IconButton
                  icon="smile"
                  title="插入表情"
                  onClick={() =>
                    setDialog({ kind: "emoji", title: "选择表情" })
                  }
                />
                <IconButton
                  icon="at"
                  title="提及智能体"
                  onClick={() =>
                    setDialog({ kind: "mention", title: "提及智能体" })
                  }
                />
                <IconButton
                  icon="paperclip"
                  title="添加附件"
                  onClick={() => uploadRef.current?.click()}
                />
                <IconButton
                  icon="plus"
                  title="关联上下文"
                  onClick={() =>
                    setDialog({ kind: "context", title: "关联上下文" })
                  }
                />
              </div>
              <textarea
                aria-label="消息内容"
                placeholder="发送消息，输入 / 唤起指令…"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    preferences.enterSend &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    sendMessage();
                  }
                }}
              />
              <Button
                primary
                icon="send"
                title="发送消息"
                disabled={!draft.trim() && !pendingFiles.length}
                onClick={sendMessage}
              />
              <input
                type="file"
                multiple
                hidden
                ref={uploadRef}
                onChange={(e) => {
                  const names = Array.from(e.target.files || []).map(
                    (f) => f.name,
                  );
                  setPendingFiles((xs) => [...xs, ...names]);
                  e.target.value = "";
                }}
              />
            </div>
          </div>
        </section>
        {drawer && renderChatDrawer()}
      </div>
    );
  }
  function renderSystem() {
    const system = route[2];
    if (system === "projects")
      return (
        <section className="system-page">
          <header className="system-header">
            <Avatar
              icon={selectedProject?.icon || "apple"}
              color={selectedProject?.color || "peach"}
              size="large"
            />
            <div>
              <h1>
                {selectedProject?.name || "项目号"}{" "}
                {selectedProject && <Badge>进行中</Badge>}
              </h1>
              <p>
                {selectedProject
                  ? selectedProject.desc
                  : "跟踪所有项目的 Issue 更新、评论和状态变更"}
              </p>
            </div>
          </header>
          {selectedProject ? (
            <>
              <div className="tabs green-tabs">
                <button className="active">
                  <Icon name="file" />
                  Issue 通知{" "}
                  <Badge tone="pink">
                    {
                      issues.filter(
                        (i) =>
                          i.project === selectedProject.id &&
                          i.status === "in_review",
                      ).length
                    }
                  </Badge>
                </button>
              </div>
              <div className="project-notifications">
                {issues
                  .filter((i) => i.project === selectedProject.id)
                  .map((issue, index) => (
                    <button
                      className="issue-notification"
                      key={issue.id}
                      onClick={() => openIssue(issue.id)}
                    >
                      <span className="issue-number">#{issue.id}</span>
                      <div className="issue-copy">
                        <h3>{issue.title}</h3>
                        <p>{issue.desc}</p>
                        <div className="flex">
                          <Badge
                            tone={
                              issue.priority.includes("高") ||
                              issue.priority.includes("紧急")
                                ? "pink"
                                : "blue"
                            }
                          >
                            {issue.priority}
                          </Badge>
                          <Badge
                            tone={
                              issue.status === "done"
                                ? "green"
                                : issue.status === "in_review"
                                  ? "purple"
                                  : "blue"
                            }
                          >
                            {statusLabels[issue.status]}
                          </Badge>
                          <span className="assignee">
                            <Avatar icon="bot" size="small" />
                            {agents.find((a) => a.id === issue.assignee)
                              ?.name || issue.assignee}
                          </span>
                          <small>
                            10-{18 - index} 更新 · {issue.comments.length}{" "}
                            条评论
                          </small>
                        </div>
                      </div>
                      <div className={`issue-art art-${index % 3}`}>
                        {index % 3 === 0 ? (
                          <>
                            <Avatar icon="apple" color="peach" size="large" />
                            <Avatar icon="sun" color="amber" size="large" />
                            <Avatar icon="apple" color="green" size="large" />
                          </>
                        ) : index % 3 === 1 ? (
                          <>
                            <Icon name="apple" size={45} />
                            <Icon name="arrow" />
                            <span>AI</span>
                            <div>
                              苹果　0.98
                              <br />
                              橙子　0.95
                              <br />
                              香蕉　0.93
                            </div>
                          </>
                        ) : (
                          <div className="mini-bars">
                            {[40, 55, 34, 67, 82, 73, 90].map((v, i) => (
                              <i key={i} style={{ height: `${v}%` }} />
                            ))}
                          </div>
                        )}
                      </div>
                    </button>
                  ))}
                {!issues.some((i) => i.project === selectedProject.id) && (
                  <Empty
                    icon="file"
                    title="暂无 Issue 动态"
                    subtitle="这个演示项目还没有关联的 Issue"
                  />
                )}
              </div>
            </>
          ) : (
            <Empty icon="file" title="请选择一个项目查看最新 Issue 通知" />
          )}
        </section>
      );
    if (system === "tasks")
      return (
        <section className="system-page">
          <header className="system-header">
            <Avatar icon="file" color="green" size="large" />
            <div>
              <h1>任务号</h1>
              <p>待你处理的任务、审核与执行状态</p>
            </div>
            <Button onClick={() => go("/workspace/issues")}>打开工作台</Button>
          </header>
          <div className="page-pad">
            <div className="tabs">
              {[
                ["all", "全部"],
                ["in_review", "待审核"],
                ["in_progress", "进行中"],
              ].map(([id, text]) => (
                <button
                  key={id}
                  className={filter === id ? "active" : ""}
                  onClick={() => setFilter(id)}
                >
                  {text}
                </button>
              ))}
            </div>
            {issues
              .filter((i) => filter === "all" || i.status === filter)
              .map((i) => (
                <button
                  key={i.id}
                  className="task-card"
                  onClick={() => openIssue(i.id)}
                >
                  <Avatar icon="file" color="blue" />
                  <div>
                    <h3>
                      #{i.id}　{i.title}
                    </h3>
                    <p>{i.desc}</p>
                  </div>
                  <Badge tone="blue">{statusLabels[i.status]}</Badge>
                  <Icon name="right" />
                </button>
              ))}
          </div>
        </section>
      );
    return (
      <section className="system-page automation-feed">
        <header className="system-header">
          <Avatar icon="bell" color="solid-blue" size="large" />
          <div>
            <h1>自动化号</h1>
            <p>为你推送重要的自动化执行结果、监控告警和任务动态</p>
          </div>
          <Button
            icon="settings"
            onClick={() =>
              setDialog({ kind: "deliveries", title: "自动化投递设置" })
            }
          >
            资源设置
          </Button>
        </header>
        <div className="page-pad">
          <Card
            title="常看的自动化"
            action={
              <button
                className="text-button"
                onClick={() => go("/workspace/automations")}
              >
                更多 ›
              </button>
            }
          >
            <div className="frequent-automations">
              {automations.map((a) => (
                <button
                  key={a.id}
                  onClick={() => setFilter(filter === a.id ? "all" : a.id)}
                  className={filter === a.id ? "selected" : ""}
                >
                  <Avatar icon={a.icon} color={a.color} size="large" />
                  <span>{a.short}</span>
                </button>
              ))}
            </div>
          </Card>
          <div className="day-divider">今天</div>
          {automations
            .filter(
              (a) =>
                deliverySources.includes(a.id) &&
                (filter === "all" || a.id === filter),
            )
            .map((a, index) => (
              <div className="feed-row" key={a.id}>
                <Avatar icon={a.icon} color={a.color} />
                <button
                  className="report-card"
                  onClick={() =>
                    setDialog({
                      kind: "automation-detail",
                      title: a.name,
                      id: a.id,
                    })
                  }
                >
                  <div className="report-text">
                    <h3>
                      {a.short}
                      {index === 0 ? " · 每日 SEO 周报" : " · 执行结果"}
                    </h3>
                    <p>{a.desc}</p>
                    <div className="report-summary">
                      {a.result}
                      <br />
                      <br />
                      运行时间：今天 09:00
                      <br />
                      触发方式：定时任务　·　演示记录
                    </div>
                  </div>
                  <div
                    className={`report-art ${a.status === "异常" ? "failed" : ""}`}
                  >
                    <strong>
                      {a.status === "异常" ? "Build failed" : a.short}
                    </strong>
                    {a.status === "异常" ? (
                      <pre>
                        × 2 tests failed
                        <br />
                        FAIL src/components/Login.test.tsx
                        <br />
                        FAIL src/utils/format.test.ts
                      </pre>
                    ) : (
                      <div className="mini-bars">
                        {[25, 35, 46, 42, 60, 76, 90].map((height, i) => (
                          <i key={i} style={{ height: `${height}%` }} />
                        ))}
                      </div>
                    )}
                  </div>
                  <time>{index * 2 + 2} 小时前</time>
                </button>
              </div>
            ))}
        </div>
      </section>
    );
  }
  function renderAgent() {
    if (!currentAgent)
      return (
        <section className="agent-welcome">
          <RobotIllustration />
          <h1>选择一个智能体查看详情</h1>
          <p>在这里管理你的 AI 智能体，支持分组、搜索、对话和配置。</p>
          <div className="welcome-features">
            {[
              ["folder", "分组管理", "按场景对智能体\n进行分组管理"],
              ["search", "搜索查找", "快速搜索智能体\n名称或功能"],
              ["chat", "发起单聊", "与智能体进行\n一对一对话"],
              ["users", "加入群聊", "将智能体添加到\n群聊中协作"],
              ["settings", "编辑配置", "查看和编辑\n智能体的配置"],
            ].map(([icon, title, text]) => (
              <div key={title}>
                <span>
                  <Icon name={icon} size={30} />
                </span>
                <h3>{title}</h3>
                <p>{text}</p>
              </div>
            ))}
          </div>
          <div className="info-banner">
            <Icon name="info" />
            这些分组仅用于界面展示和便捷管理，
            <br />与 Multica Squad 的组织架构无关。
          </div>
        </section>
      );
    const a = currentAgent;
    const config = route[2] === "config";
    const edit = () =>
      setDialog({ kind: "agent-edit", title: "编辑智能体配置", id: a.id });
    return (
      <section className="agent-detail">
        <header className="agent-detail-header">
          <Avatar icon={a.icon} color={a.color} size="large" />
          <div className="grow">
            <h1>
              {a.name}{" "}
              <Badge>
                <span className="dot" />
                {a.online ? "在线" : "离线"}
              </Badge>
            </h1>
            <p>
              {config
                ? a.desc + "，提供代码生成、问题排查和最佳实践建议。"
                : a.role}
            </p>
            <div className="tags">
              {["前端开发", "React", "Vue", "页面实现", "前端调试"].map((t) => (
                <span key={t}>{t}</span>
              ))}
            </div>
          </div>
          <div className="flex">
            <Button
              icon="chat"
              primary={!config}
              onClick={() => openChat(a.id)}
            >
              发起私聊
            </Button>
            <Button
              icon="users"
              onClick={() =>
                setDialog({ kind: "join-group", title: "加入群聊", id: a.id })
              }
            >
              加入群聊
            </Button>
            <Button
              icon="settings"
              primary={config}
              onClick={() => (config ? edit() : go(`/agents/${a.id}/config`))}
            >
              编辑配置
            </Button>
            {config && (
              <IconButton
                icon="back"
                title="返回智能体概览"
                onClick={() => go(`/agents/${a.id}`)}
              />
            )}
          </div>
        </header>
        {config && (
          <div className="tabs">
            {[
              ["mcp", "配置与能力"],
              ["runs", "运行记录"],
              ["history", "对话历史"],
            ].map(([id, title]) => (
              <button
                className={tab === id ? "active" : ""}
                key={id}
                onClick={() => setTab(id)}
              >
                {title}
              </button>
            ))}
          </div>
        )}
        {config && tab !== "mcp" ? (
          <Card title={tab === "runs" ? "运行记录" : "对话历史"}>
            <ActivityList onOpen={() => demoAction("运行详情", "run")} />
            <Button icon="chat" onClick={() => openChat(a.id)}>
              打开完整会话
            </Button>
          </Card>
        ) : (
          <div className="agent-grid">
            {!config && (
              <Card
                title="基础资料"
                icon="users"
                action={<Button onClick={edit}>编辑</Button>}
              >
                <div className="basic-profile">
                  <div>
                    <Avatar icon={a.icon} color={a.color} size="large" />
                    <Button onClick={edit}>更换头像</Button>
                  </div>
                  <dl>
                    <dt>名称</dt>
                    <dd>{a.name}</dd>
                    <dt>角色</dt>
                    <dd>{a.role}</dd>
                    <dt>描述</dt>
                    <dd>
                      {a.desc}
                      ，能够根据需求完成页面开发、交互实现、前端调试与性能优化。
                    </dd>
                    <dt>状态</dt>
                    <dd>
                      <Badge>{a.online ? "在线" : "离线"}</Badge>
                    </dd>
                  </dl>
                </div>
              </Card>
            )}
            <Card
              title={config ? "1　角色配置" : "角色配置"}
              icon="lock"
              action={
                <Button icon={config ? "edit" : undefined} onClick={edit}>
                  编辑
                </Button>
              }
            >
              <h4>System Prompt（系统提示词）</h4>
              <div className="text-panel">
                {a.prompt ||
                  "你是一位资深的前端开发工程师，熟悉 React、Vue、TypeScript 和现代前端工程化工具。你擅长将产品需求转化为高质量、可维护的前端代码，关注用户体验、可访问性和性能优化。"}
              </div>
              <h4>行为指令</h4>
              <div className="text-panel">
                1. 理解用户需求，先进行简要分析，再给出解决方案。
                <br />
                2. 优先提供可直接运行的代码示例，并解释关键实现思路。
                <br />
                3. 遵循前端最佳实践，关注性能、可访问性和代码可维护性。
                <br />
                4. 如遇到不确定的问题，主动查阅相关文档并给出建议。
              </div>
            </Card>
            <Card
              title={config ? "2　模型与运行时" : "模型与运行时"}
              icon="box"
              action={<Button onClick={edit}>编辑</Button>}
            >
              <dl>
                <dt>使用模型</dt>
                <dd>
                  <Avatar icon="orbit" color="slate" size="small" /> GPT-4o{" "}
                  <Icon name="down" size={15} />
                </dd>
                <dt>运行时环境</dt>
                <dd>
                  <Icon name="code" /> 前端开发环境（Node.js 20）
                </dd>
                <dt>模型参数</dt>
                <dd>
                  <div className="tags">
                    <span>温度 0.7</span>
                    <span>Top P 0.9</span>
                    <span>最大 Token 8192</span>
                  </div>
                </dd>
                <dt>并发限制</dt>
                <dd>
                  <Icon name="layers" /> 5 个会话并发
                </dd>
              </dl>
            </Card>
            <Card
              title={config ? "3　MCP / Skills" : "MCP / Skills"}
              icon="plug"
              action={
                <Button
                  onClick={() =>
                    setDialog({
                      kind: "bindings",
                      title: "管理 MCP / Skills 授权",
                      id: a.id,
                    })
                  }
                >
                  管理
                </Button>
              }
            >
              <div className="tabs small-tabs">
                {["mcp", "skills"].map((t) => (
                  <button
                    key={t}
                    className={(config ? "mcp" : tab) === t ? "active" : ""}
                    onClick={() =>
                      config
                        ? setDialog({
                            kind: "bindings",
                            title: "管理 MCP / Skills 授权",
                            id: a.id,
                          })
                        : setTab(t)
                    }
                  >
                    {t === "mcp" ? "MCP (3)" : "Skills (3)"}
                  </button>
                ))}
              </div>
              {(tab === "skills" && !config ? skills : tools.slice(0, 3)).map(
                (t) => (
                  <div className="binding-row" key={t.id}>
                    <Avatar icon={t.icon} color={t.color} size="small" />
                    <strong>{t.name}</strong>
                    <small>
                      {t.short === "GitHub"
                        ? "仓库读取、PR 创建与代码提交"
                        : t.desc.slice(0, 16)}
                    </small>
                    <button
                      className={`switch ${isBound(t.id) ? "on" : ""}`}
                      role="switch"
                      aria-checked={!!isBound(t.id)}
                      aria-label={`授权${t.name}`}
                      onClick={() => {
                        toggleBinding(t.id);
                        notify("本地演示授权已更新");
                      }}
                    />
                    <span>{isBound(t.id) ? "已启用" : "已禁用"}</span>
                  </div>
                ),
              )}
            </Card>
            {config && (
              <Card
                title="4　执行权限"
                icon="shield"
                action={
                  <Button onClick={() => demoAction("执行权限", "permissions")}>
                    查看
                  </Button>
                }
              >
                <dl>
                  <dt>环境变量（3）</dt>
                  <dd>
                    <div className="tags">
                      <span>OPENAI_API_KEY 引用</span>
                      <span>GITHUB_TOKEN 引用</span>
                    </div>
                  </dd>
                  <dt>工具权限（4）</dt>
                  <dd>
                    <div className="tags">
                      <span>文件读写</span>
                      <span>终端执行</span>
                      <span>浏览器控制</span>
                    </div>
                  </dd>
                  <dt>访问控制</dt>
                  <dd>仅组织成员可使用</dd>
                </dl>
              </Card>
            )}
            <Card
              title={config ? "5　项目关系" : "项目关系"}
              icon="folder"
              action={
                <Button
                  onClick={() =>
                    setDialog({ kind: "project-select", title: "管理关联项目" })
                  }
                >
                  管理
                </Button>
              }
            >
              <h4>关联项目（2）</h4>
              {projects.slice(0, 2).map((p) => (
                <button
                  key={p.id}
                  className="compact-row"
                  onClick={() => go(`/chat/system/projects/${p.id}`)}
                >
                  <Icon name="folder" size={18} />
                  <strong>{p.full}</strong>
                  <Badge tone="blue">前端开发</Badge>
                  <span className="online">进行中</span>
                </button>
              ))}
              <h4>关联群聊（2）</h4>
              {["Demo Studio 开发协作群", "技术方案评审群"].map((t, i) => (
                <button
                  className="compact-row"
                  key={t}
                  onClick={() => go(`/chat/groups/${i ? "team" : "fruit"}`)}
                >
                  <Icon name="chat" size={18} />
                  {t}
                  <small>12 人</small>
                  <span className="blue-text">打开</span>
                </button>
              ))}
            </Card>
            <Card
              title={config ? "6　最近活动" : "最近活动"}
              icon="clock"
              action={
                <button
                  className="text-button"
                  onClick={() => demoAction("全部活动", "activity")}
                >
                  查看全部
                </button>
              }
            >
              <ActivityList onOpen={() => demoAction("活动详情", "activity")} />
            </Card>
          </div>
        )}
      </section>
    );
  }
  function renderTools() {
    const skill = route[1] === "skills";
    const dataset = skill ? skills : tools;
    const item = dataset.find((t) => t.id === route[2]);
    if (!item)
      return (
        <section className="tools-page page-pad">
          <div className="tools-intro">
            <p>连接外部能力，扩展 AI 的工作边界</p>
            <div className="info-banner">
              <Icon name="info" size={18} />
              演示数据仅用于原型交互，工具尚未连接后端。
            </div>
          </div>
          <Card
            title="最近使用"
            action={<small>最近使用过的工具 · 演示</small>}
          >
            <div className="recent-tools">
              {dataset.slice(0, 4).map((t) => (
                <button
                  key={t.id}
                  onClick={() => go(`/tools/${route[1]}/${t.id}`)}
                >
                  <Avatar icon={t.icon} color={t.color} />
                  <div>
                    <strong>{t.short}</strong>
                    <p>{t.desc.slice(0, 16)}</p>
                  </div>
                </button>
              ))}
            </div>
          </Card>
          <Card
            title="我的常用"
            action={<small>原型展示区域 · 收藏功能暂缓</small>}
          >
            <div className="favorite-tools">
              {dataset.slice(0, 3).map((t) => (
                <button
                  key={t.id}
                  onClick={() => go(`/tools/${route[1]}/${t.id}`)}
                >
                  <Avatar icon={t.icon} color={t.color} />
                  <div>
                    <h3>{t.name}</h3>
                    <p>{t.desc}</p>
                    <Badge tone={t.configured ? "green" : "gray"}>
                      ●{" "}
                      {t.configured ? (skill ? "已安装" : "已配置") : "未配置"}
                    </Badge>
                  </div>
                  <Icon name="right" size={18} />
                </button>
              ))}
            </div>
          </Card>
          <Card
            title={skill ? "全部 Skills" : "全部 MCP"}
            action={
              <div className="flex">
                <select
                  aria-label="工具状态筛选"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  <option value="all">全部状态</option>
                  <option value="yes">已配置</option>
                  <option value="no">未配置</option>
                </select>
              </div>
            }
          >
            <div className="tool-table">
              {dataset
                .filter(
                  (t) =>
                    matches(t.name + t.desc) &&
                    (filter === "all" || t.configured === (filter === "yes")),
                )
                .map((t) => (
                  <button
                    key={t.id}
                    className="tool-table-row"
                    onClick={() => go(`/tools/${route[1]}/${t.id}`)}
                  >
                    <Avatar icon={t.icon} color={t.color} />
                    <div className="grow">
                      <h3>{t.name}</h3>
                      <p>{t.desc}</p>
                    </div>
                    <Badge tone={t.configured ? "green" : "gray"}>
                      ●{" "}
                      {t.configured ? (skill ? "已安装" : "已配置") : "未配置"}
                    </Badge>
                    <Icon name="right" size={18} />
                  </button>
                ))}
              {!dataset.some(
                (t) =>
                  matches(t.name + t.desc) &&
                  (filter === "all" || t.configured === (filter === "yes")),
              ) && (
                <Empty
                  title="没有匹配的工具"
                  subtitle="试试其它关键词或清除筛选"
                />
              )}
            </div>
          </Card>
        </section>
      );
    return (
      <section className="tool-detail page-pad">
        <div className="breadcrumb">
          <button onClick={() => go("/tools/mcp")}>工具</button>
          <Icon name="right" size={16} />
          <button onClick={() => go(`/tools/${route[1]}`)}>
            {skill ? "Skills" : "MCP"}
          </button>
          <Icon name="right" size={16} />
          <span>{item.name}</span>
        </div>
        <Card className="tool-hero">
          <div className="flex">
            <Avatar icon={item.icon} color={item.color} size="large" />
            <div className="grow">
              <h1>
                {item.name} <Badge>● {skill ? "已安装" : "已连接"}</Badge>
              </h1>
              <p>{item.desc}</p>
            </div>
            <Button
              primary={!skill}
              icon={skill ? "book" : "settings"}
              onClick={() =>
                setDialog({
                  kind: skill ? "skill-content" : "tool-config",
                  title: skill ? "SKILL.md" : `${item.name} 配置`,
                  id: item.id,
                })
              }
            >
              {skill ? "查看内容" : "配置"}
            </Button>
            <Button
              icon={skill ? "edit" : "play"}
              onClick={() =>
                setDialog({
                  kind: skill ? "skill-edit" : "connection",
                  title: skill ? "编辑 Skill" : "测试连接",
                  id: item.id,
                })
              }
            >
              {skill ? "编辑" : "测试连接"}
            </Button>
            {skill && (
              <Button
                icon="refresh"
                onClick={() => demoAction("更新 Skill", "update")}
              >
                更新
              </Button>
            )}
          </div>
          {!skill && (
            <div className="info-banner">
              <Icon name="info" />
              群聊不单独保存 MCP 配置，需在 Agent 中授权后使用此 MCP。
            </div>
          )}
        </Card>
        <div className="tool-grid">
          <div>
            <Card
              title="基本信息"
              action={
                !skill && (
                  <Button
                    icon="edit"
                    onClick={() =>
                      setDialog({
                        kind: "tool-config",
                        title: "编辑基本信息",
                        id: item.id,
                      })
                    }
                  >
                    编辑
                  </Button>
                )
              }
            >
              <dl>
                <dt>名称</dt>
                <dd>{item.name}</dd>
                <dt>描述</dt>
                <dd>{item.desc}</dd>
                <dt>来源</dt>
                <dd>Multica 官方 · 演示</dd>
                <dt>版本</dt>
                <dd>v1.2.0</dd>
              </dl>
            </Card>
            <Card
              title="配置"
              action={
                !skill && (
                  <Button
                    icon="edit"
                    onClick={() =>
                      setDialog({
                        kind: "tool-config",
                        title: "编辑配置",
                        id: item.id,
                      })
                    }
                  >
                    编辑
                  </Button>
                )
              }
            >
              {skill ? (
                <>
                  <button
                    className="file-card"
                    onClick={() =>
                      setDialog({
                        kind: "skill-content",
                        title: "SKILL.md",
                        id: item.id,
                      })
                    }
                  >
                    <Avatar icon="file" color="slate" size="small" />
                    <span>
                      <strong>SKILL.md</strong>
                      <small>查看技能说明、能力定义和使用示例</small>
                    </span>
                    <Icon name="book" />
                  </button>
                  <dl>
                    <dt>安装位置</dt>
                    <dd>~/.multica/skills/{item.id}</dd>
                    <dt>依赖要求</dt>
                    <dd>
                      Node.js ≥ 18
                      <br />
                      Playwright CLI ≥ 1.40
                      <br />
                      浏览器依赖（Chromium / Firefox / WebKit）
                    </dd>
                    <dt>运行时</dt>
                    <dd>本地运行时（Local Runtime）</dd>
                    <dt>环境变量</dt>
                    <dd>无需额外配置</dd>
                  </dl>
                </>
              ) : (
                <dl>
                  <dt>Server</dt>
                  <dd>{item.name} Server</dd>
                  <dt>连接方式</dt>
                  <dd>HTTP（SSE）</dd>
                  <dt>服务地址</dt>
                  <dd>
                    <code>https://api.github.com/mcp</code>
                    <Icon name="copy" size={15} />
                  </dd>
                  <dt>安装模式</dt>
                  <dd>远程服务</dd>
                  <dt>环境变量</dt>
                  <dd>
                    <div className="tags">
                      <span>GITHUB_TOKEN 安全引用</span>
                      <span>GITHUB_OWNER</span>
                    </div>
                  </dd>
                </dl>
              )}
            </Card>
            {skill ? (
              <Card title="技能说明 / 工作流程">
                {[
                  "解析用户需求",
                  "使用 Playwright CLI 执行操作",
                  "验证结果",
                  "输出执行报告",
                ].map((t, i) => (
                  <div className="workflow-step" key={t}>
                    <Badge tone="blue">{i + 1}</Badge>
                    <div>
                      <strong>{t}</strong>
                      <p>理解测试目标，执行页面操作并检查实际结果。</p>
                    </div>
                  </div>
                ))}
              </Card>
            ) : (
              renderAssociatedAgents()
            )}
          </div>
          <div>
            <Card
              title="状态"
              action={
                <Button
                  icon="refresh"
                  onClick={() =>
                    demoAction(
                      skill ? "运行环境检查" : "刷新连接状态",
                      "connection",
                    )
                  }
                >
                  {skill ? "重新检查" : "刷新"}
                </Button>
              }
            >
              <div className="status-big">
                <Avatar icon="success" color="green" />
                <div>
                  <strong>{skill ? "已安装" : "已连接"}</strong>
                  <p>
                    {skill
                      ? "Skill 已安装，可在 Agent 中使用。"
                      : "连接正常，可以正常使用所有工具。"}
                    （原型演示）
                  </p>
                </div>
              </div>
              {skill ? (
                <>
                  <div className="text-panel">
                    运行时环境检查<p>✓ Node.js　　v20.10.0</p>
                    <p>✓ Playwright CLI　　v1.42.0</p>
                    <p>✓ 浏览器依赖　　Chromium / Firefox / WebKit</p>
                  </div>
                  <div className="warning-banner">
                    <Icon name="alert" />
                    <div>
                      <strong>仅安装 Skill 不代表可运行</strong>
                      <p>需对应运行时安装依赖，才能正常执行相关操作。</p>
                    </div>
                  </div>
                </>
              ) : (
                <div className="metric-pair">
                  <div>
                    最后检查时间<strong>2025-04-28 14:32:18</strong>
                  </div>
                  <div>
                    响应时间<strong>328 ms</strong>
                  </div>
                </div>
              )}
            </Card>
            {skill ? (
              renderAssociatedAgents()
            ) : (
              <Card title="能力 / Tools">
                <p>
                  提供以下工具供 Agent 调用，支持仓库、Issue、PR、文件等操作。
                </p>
                <div className="capabilities">
                  {[
                    ["folder", "仓库读取"],
                    ["file", "文件读取"],
                    ["file", "Issue 查询"],
                    ["search", "代码搜索"],
                    ["code", "PR 创建"],
                    ["chat", "评论操作"],
                  ].map(([icon, name]) => (
                    <button key={name} onClick={() => demoAction(name, "tool")}>
                      <Icon name={icon} />
                      <span>
                        <strong>{name}</strong>
                        <small>查看工具输入与输出</small>
                      </span>
                      <Icon name="right" size={16} />
                    </button>
                  ))}
                </div>
              </Card>
            )}
            <Card
              title="最近活动"
              action={
                <button
                  className="text-button"
                  onClick={() => demoAction("工具活动", "activity")}
                >
                  查看全部 ›
                </button>
              }
            >
              <ActivityList onOpen={() => demoAction("工具调用详情", "tool")} />
            </Card>
          </div>
        </div>
      </section>
    );
  }
  function renderAssociatedAgents() {
    return (
      <Card
        title="关联 Agent"
        action={
          <Button
            icon="settings"
            onClick={() => setDialog({ kind: "bindings", title: "管理授权" })}
          >
            管理授权
          </Button>
        }
      >
        <p>只有被授权的 Agent 可以使用此工具。</p>
        <div className="associated-agents">
          {agents.slice(0, 4).map((a) => (
            <button key={a.id} onClick={() => go(`/agents/${a.id}`)}>
              <Avatar icon={a.icon} color={a.color} size="small" />
              <span>
                <strong>{a.name}</strong>
                <small>{a.role}</small>
              </span>
              <Badge>已授权</Badge>
              <Icon name="right" size={14} />
            </button>
          ))}
        </div>
      </Card>
    );
  }
  function renderWorkspace() {
    const section = route[1] || "projects";
    return (
      <section className="workspace-page page-pad">
        <header className="page-heading">
          <h1>
            {section === "automations"
              ? "Autopilots"
              : section === "issues"
                ? "Issues"
                : "Projects"}
          </h1>
          <div className="flex">
            <IconButton
              icon="bell"
              title="打开任务通知"
              onClick={() => go("/chat/system/tasks")}
            />
            <Button
              icon="plus"
              onClick={() =>
                setDialog({
                  kind:
                    section === "issues" ? "issue-create" : "create-via-chat",
                  title:
                    section === "issues"
                      ? "新建 Issue"
                      : section === "projects"
                        ? "新建项目"
                        : "新建自动化",
                })
              }
            >
              新建
            </Button>
          </div>
        </header>
        {section === "issues" ? (
          <>
            <div className="issue-toolbar">
              <div className="tabs">
                {[
                  ["all", "全部"],
                  ["human", "给人的"],
                  ["agent", "给智能体的"],
                ].map(([id, title]) => (
                  <button
                    key={id}
                    className={
                      tab === id || (tab === "mcp" && id === "all")
                        ? "active"
                        : ""
                    }
                    onClick={() => setTab(id)}
                  >
                    {title}
                  </button>
                ))}
              </div>
              <select
                aria-label="Issue 状态筛选"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="all">全部状态</option>
                {statuses.map((s) => (
                  <option key={s} value={s}>
                    {statusLabels[s]}
                  </option>
                ))}
              </select>
            </div>
            <div className="issue-table">
              <div className="issue-table-head">
                <span>标识</span>
                <span>标题</span>
                <span>状态</span>
                <span>优先级</span>
                <span>负责人</span>
                <span>项目</span>
              </div>
              {issues
                .filter(
                  (i) =>
                    matches(i.title + i.id) &&
                    (filter === "all" || i.status === filter) &&
                    (tab === "human"
                      ? !agents.some((a) => a.id === i.assignee)
                      : tab === "agent"
                        ? agents.some((a) => a.id === i.assignee)
                        : true),
                )
                .map((i) => (
                  <button
                    key={i.id}
                    className="issue-table-row"
                    onClick={() => openIssue(i.id)}
                  >
                    <small>#{i.id}</small>
                    <strong>{i.title}</strong>
                    <Badge
                      tone={
                        i.status === "done"
                          ? "green"
                          : i.status === "blocked"
                            ? "pink"
                            : "blue"
                      }
                    >
                      {statusLabels[i.status]}
                    </Badge>
                    <span>{i.priority}</span>
                    <span>
                      {agents.find((a) => a.id === i.assignee)?.name ||
                        i.assignee}
                    </span>
                    <small>
                      {projects.find((p) => p.id === i.project)?.name}
                    </small>
                  </button>
                ))}
              {!issues.some(
                (i) =>
                  matches(i.title + i.id) &&
                  (filter === "all" || i.status === filter) &&
                  (tab === "human"
                    ? !agents.some((a) => a.id === i.assignee)
                    : tab === "agent"
                      ? agents.some((a) => a.id === i.assignee)
                      : true),
              ) && (
                <Empty
                  title="没有匹配的 Issue"
                  subtitle="调整关键词、负责人类型或状态筛选"
                />
              )}
            </div>
            <p className="muted">
              七个状态与 Multica 保持一致 · 本页为本地交互原型
            </p>
          </>
        ) : section === "projects" ? (
          <>
            <Card title="常用项目">
              <div className="frequent-projects">
                {projects.slice(0, 4).map((p) => (
                  <button
                    key={p.id}
                    onClick={() =>
                      setDialog({
                        kind: "project-detail",
                        title: p.full,
                        id: p.id,
                      })
                    }
                  >
                    <Avatar icon={p.icon} color={p.color} />
                    <span>
                      <strong>{p.full}</strong>
                      <small>{p.desc.slice(0, 11)}</small>
                    </span>
                  </button>
                ))}
              </div>
            </Card>
            <div className="workspace-cards">
              {projects
                .filter((p) => matches(p.name + p.desc))
                .map((p, index) => (
                  <button
                    className="workspace-card"
                    key={p.id}
                    onClick={() =>
                      setDialog({
                        kind: "project-detail",
                        title: p.full,
                        id: p.id,
                      })
                    }
                  >
                    <Avatar icon={p.icon} color={p.color} size="large" />
                    <div className="workspace-copy">
                      <h2>{p.full}</h2>
                      <p>{p.desc}</p>
                      <div className="workspace-update">
                        <Icon name="chat" size={22} />
                        <span>
                          <a>新问题：</a> #{index === 0 ? "1287" : "564"}{" "}
                          {p.update}
                        </span>
                        <Badge tone="gray">+{index + 1}</Badge>
                      </div>
                    </div>
                    <Badge tone={p.status === "测试中" ? "amber" : "green"}>
                      {p.status}
                    </Badge>
                    <span className="count">{p.count || 1}</span>
                    <small>{index * 2 + 2} 小时前</small>
                    <Icon name="more" />
                  </button>
                ))}
            </div>
          </>
        ) : (
          <>
            <Card title="常用自动化">
              <div className="frequent-projects">
                {automations.map((a) => (
                  <button
                    key={a.id}
                    onClick={() =>
                      setDialog({
                        kind: "automation-detail",
                        title: a.name,
                        id: a.id,
                      })
                    }
                  >
                    <Avatar icon={a.icon} color={a.color} />
                    <span>
                      <strong>{a.short}</strong>
                      <small>{a.desc.slice(0, 11)}</small>
                    </span>
                  </button>
                ))}
              </div>
            </Card>
            <div className="workspace-cards">
              {automations
                .filter((a) => matches(a.name + a.desc + a.short))
                .map((a, index) => (
                  <button
                    className="workspace-card automation-card"
                    key={a.id}
                    onClick={() =>
                      setDialog({
                        kind: "automation-detail",
                        title: a.name,
                        id: a.id,
                      })
                    }
                  >
                    <Avatar icon={a.icon} color={a.color} size="large" />
                    <div className="workspace-copy">
                      <h2>{a.name}</h2>
                      <p>{a.desc}</p>
                      <div className="workspace-update">
                        <Icon name="chat" size={21} />
                        <span>
                          <a className={a.status === "异常" ? "red-text" : ""}>
                            {a.status === "异常" ? "运行失败：" : "最新运行："}
                          </a>
                          {a.result}
                        </span>
                      </div>
                      <div className="workspace-update">
                        <Icon name="clock" size={20} />
                        {a.time}
                      </div>
                    </div>
                    <Badge
                      tone={
                        a.status === "异常"
                          ? "pink"
                          : a.status === "等待中"
                            ? "blue"
                            : "green"
                      }
                    >
                      {a.status}
                    </Badge>
                    <small>{index * 2 + 2} 小时前</small>
                    <Icon name="more" />
                  </button>
                ))}
            </div>
          </>
        )}
      </section>
    );
  }
  function renderRuntimes() {
    const name = decodeURIComponent(route[1] || "Claude");
    return (
      <section className="runtime-page page-pad">
        <div className="breadcrumb">
          运行时 <Icon name="right" size={16} /> Mac Studio{" "}
          <Icon name="right" size={16} />
          <span>{name}</span>
        </div>
        <div className="runtime-columns">
          <div>
            <Card className="runtime-summary">
              <div className="flex">
                <Avatar
                  icon={name === "Claude" ? "sun" : "terminal"}
                  color="peach"
                />
                <h1>{name}</h1>
                <Badge>⌄ 在线</Badge>
                <p>最后活跃 2 小时前</p>
              </div>
              <div className="runtime-facts">
                <div>
                  所有者<strong>Demo Owner</strong>
                </div>
                <div>
                  设备<strong>Mac Studio</strong>
                </div>
                <div>
                  运行时版本<strong>2.1.231（{name}）</strong>
                </div>
              </div>
              <details className="technical">
                <summary>技术详情</summary>
                <dl>
                  <dt>操作系统</dt>
                  <dd>macOS · arm64</dd>
                  <dt>连接方式</dt>
                  <dd>本地 Daemon</dd>
                  <dt>服务状态</dt>
                  <dd>演示在线 · 未读取实际机器信息</dd>
                </dl>
              </details>
            </Card>
            <div className="chart-toolbar">
              <span>统计维度</span>
              <div className="segmented">
                <button
                  className={period === "day" ? "active" : ""}
                  onClick={() => setPeriod("day")}
                >
                  每日
                </button>
                <button
                  className={period === "week" ? "active" : ""}
                  onClick={() => setPeriod("week")}
                >
                  每周
                </button>
              </div>
              <span className="grow" />
              <span>时间范围</span>
              <div className="segmented">
                {["7", "30", "90"].map((v) => (
                  <button
                    key={v}
                    className={range === v ? "active" : ""}
                    onClick={() => setRange(v)}
                  >
                    {v} 天
                  </button>
                ))}
              </div>
            </div>
            <div className="warning-banner">
              <Icon name="alert" />
              <div>
                5 个模型尚未维护价格 — 这些模型的 token 不会计入成本统计。
                <small>
                  claude/GLM-5.2、claude/GLM-5.2[1m]、claude/deepseek-flash
                </small>
              </div>
            </div>
            <div className="metrics runtime-metrics">
              {[
                ["database", "成本", "未提供", "模型价格缺失"],
                ["file", "缓存节省", "未提供", "需价格合同支持"],
                [
                  "chart",
                  "Tokens",
                  range === "7" ? "402.1M" : range === "90" ? "4.6B" : "1.7B",
                  `演示数据 · ${range} 天`,
                ],
              ].map(([icon, title, value, sub]) => (
                <Card key={title}>
                  <Avatar
                    icon={icon}
                    color={icon === "chart" ? "purple" : "blue"}
                    size="small"
                  />
                  <span>
                    {title} · {range} 天
                  </span>
                  <h2>{value}</h2>
                  <small>{sub}</small>
                </Card>
              ))}
            </div>
            <Card title="运行时资源消耗">
              <div className="segmented">
                {[
                  ["mcp", "成本"],
                  ["tokens", "Tokens"],
                  ["heatmap", "热力图"],
                ].map(([id, text]) => (
                  <button
                    key={id}
                    className={tab === id ? "active" : ""}
                    onClick={() => setTab(id)}
                  >
                    {text}
                  </button>
                ))}
              </div>
              {tab === "tokens" ? (
                <TokenChart count={Number(range)} weekly={period === "week"} />
              ) : tab === "heatmap" ? (
                <div className="heatmap">
                  {Array.from({ length: 112 }, (_, i) => (
                    <span
                      title={`演示活动：${i % 7} 次`}
                      key={i}
                      style={{ opacity: 0.12 + ((i * 7) % 9) / 10 }}
                    />
                  ))}
                </div>
              ) : (
                <Empty
                  icon="chart"
                  title="暂无成本数据"
                  subtitle="模型尚未维护价格，相关 Token 无法折算费用。"
                />
              )}
            </Card>
          </div>
          <aside>
            <Card
              title="服务中的智能体"
              action={<small>{agents.length} 个智能体</small>}
            >
              {agents
                .filter((a) => matches(a.name))
                .map((a) => (
                  <button
                    className="runtime-agent"
                    key={a.id}
                    onClick={() => go(`/agents/${a.id}`)}
                  >
                    <Avatar icon={a.icon} color={a.color} size="small" />
                    <div>
                      <strong>{a.name}</strong>
                      <span className={`online ${a.online ? "" : "offline"}`}>
                        {a.online ? "在线" : "离线"}
                      </span>
                    </div>
                    <Icon name="right" size={15} />
                  </button>
                ))}
            </Card>
            <Card title="运行时诊断">
              <p>可见性</p>
              <Badge tone="gray">
                <Icon name="lock" size={13} /> 私有
              </Badge>
              <div className="info-banner">
                运行时保持只读，不修改设备、可见性或后台配置。
              </div>
            </Card>
          </aside>
        </div>
      </section>
    );
  }
  function renderStatistics() {
    if (route[1] === "quota")
      return (
        <section className="page-pad quota-page">
          <header className="page-heading">
            <Avatar icon="chart" color="green" size="large" />
            <div className="grow">
              <h1>额度 / 重置</h1>
              <p>查看各模型提供商的额度使用情况和重置时间</p>
            </div>
          </header>
          <Empty
            icon="clock"
            title="额度与重置功能暂缓"
            subtitle="当前版本没有统一的余额、订阅额度和重置日期接口。"
          >
            <Button onClick={() => go("/statistics/usage")}>
              查看 Token 用量
            </Button>
          </Empty>
        </section>
      );
    const factor = usageFactor(range);
    const tokens = baseTokens;
    const rows = usageRows(agents, range);
    const totalTokens = rows.reduce((sum, row) => sum + row.total, 0);
    const inputTokens = rows.reduce((sum, row) => sum + row.input, 0);
    return (
      <section className="statistics-page page-pad">
        <header className="page-heading">
          <Avatar icon="chart" color="purple" size="large" />
          <div className="grow">
            <h1>Token 用量</h1>
            <p>查看各智能体的 Token 使用情况，分析使用趋势和成本消耗。</p>
          </div>
          <select
            aria-label="统计时间范围"
            value={range}
            onChange={(e) => setRange(e.target.value)}
          >
            <option value="7">最近 7 天</option>
            <option value="30">最近 30 天</option>
            <option value="90">最近 90 天</option>
          </select>
        </header>
        <div className="metrics stats-metrics">
          {[
            ["database", "总 Token 用量", totalTokens / factor, "28%"],
            ["upload", "输入 Token", inputTokens / factor, "32%"],
            [
              "download",
              "输出 Token",
              (totalTokens - inputTokens) / factor,
              "18%",
            ],
            ["calendar", "日均 Token", totalTokens / Number(range), "28%"],
          ].map(([icon, title, amount, growth]) => (
            <Card key={title}>
              <div className="flex">
                <Icon name={String(icon)} />
                <strong>{title}</strong>
                <Icon name="info" size={15} />
              </div>
              <h2>
                {Math.round(
                  Number(amount) * (title === "日均 Token" ? 1 : factor),
                ).toLocaleString()}
              </h2>
              <p>
                <a>↑ {growth}</a>　<span>较上期 · 演示</span>
              </p>
            </Card>
          ))}
        </div>
        <Card
          title="Token 使用趋势"
          action={
            <div className="flex">
              <select
                aria-label="趋势粒度"
                value={period}
                onChange={(e) => setPeriod(e.target.value)}
              >
                <option value="day">按天</option>
                <option value="week">按周</option>
              </select>
              <span className="legend input-legend">输入 Token</span>
              <span className="legend output-legend">输出 Token</span>
              <IconButton
                icon="download"
                title="导出用量 CSV"
                onClick={exportUsage}
              />
            </div>
          }
        >
          <TokenChart count={Number(range)} weekly={period === "week"} />
        </Card>
        <Card
          title="智能体 Token 用量排行"
          action={<small>按用量排序 · 演示数据</small>}
        >
          <div className="usage-table">
            <div className="usage-row usage-head">
              <span>#</span>
              <span>智能体</span>
              <span>Token 用量</span>
              <span>占比</span>
              <span>较上期</span>
              <span>最后活跃时间</span>
              <span>操作</span>
            </div>
            {agents
              .slice(0, 6)
              .filter((a) => matches(a.name + a.desc))
              .map((a, index) => (
                <div className="usage-row" key={a.id}>
                  <small>{index + 1}</small>
                  <button
                    className="flex usage-agent"
                    onClick={() => go(`/agents/${a.id}`)}
                  >
                    <Avatar icon={a.icon} color={a.color} size="small" />
                    <span>
                      <strong>{a.name}</strong>
                      <small>{a.role}</small>
                    </span>
                  </button>
                  <strong>
                    {Math.round(tokens[index] * factor).toLocaleString()}
                  </strong>
                  <div className="flex">
                    <small>
                      {((tokens[index] / 12437320) * 100).toFixed(1)}%
                    </small>
                    <div className="progress">
                      <i
                        style={{
                          width: `${(tokens[index] / 12437320) * 100}%`,
                        }}
                      />
                    </div>
                  </div>
                  <span className={index === 2 ? "red-text" : "green-text"}>
                    {index === 2 ? "↓ 6%" : `↑ ${42 - index * 6}%`}
                  </span>
                  <small>10-31 15:24</small>
                  <IconButton
                    icon="more"
                    title={`${a.name}用量详情`}
                    onClick={() =>
                      setDialog({
                        kind: "usage-detail",
                        title: `${a.name} · Token 用量`,
                        id: a.id,
                      })
                    }
                  />
                </div>
              ))}
          </div>
        </Card>
      </section>
    );
  }
  function exportUsage() {
    const csv = usageCsv(agents, range);
    const url = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "agent-chat-dots-demo-usage.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    notify("已导出演示用量 CSV");
  }
  function renderDialog(): ReactNode {
    if (!dialog) return null;
    const { kind, title, id } = dialog;
    const close = () => setDialog(null);
    const a = agents.find((a) => a.id === id);
    const issue = issues.find((i) => i.id === id);
    let body: ReactNode;
    if (kind === "issue" && issue)
      body = (
        <div className="issue-dialog">
          <div className="issue-dialog-meta">
            <Badge tone="gray">
              {projects.find((p) => p.id === issue.project)?.full}
            </Badge>
            <small>#{issue.id} · 本地演示</small>
          </div>
          <h1>{issue.title}</h1>
          <div className="issue-properties">
            <label>
              状态
              <select
                value={issue.status}
                onChange={(e) => {
                  updateIssue(issue.id, { status: e.target.value });
                  notify("已更新本地 Issue 状态");
                }}
              >
                {statuses.map((s) => (
                  <option key={s} value={s}>
                    {statusLabels[s]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              优先级
              <select
                value={issue.priority}
                onChange={(e) =>
                  updateIssue(issue.id, { priority: e.target.value })
                }
              >
                {["P0 - 紧急", "P1 - 高", "P2 - 中", "P3 - 低"].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              负责人
              <select
                value={issue.assignee}
                onChange={(e) =>
                  updateIssue(issue.id, { assignee: e.target.value })
                }
              >
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
                {!agents.some((a) => a.id === issue.assignee) && (
                  <option value={issue.assignee}>{issue.assignee}</option>
                )}
              </select>
            </label>
          </div>
          <h3>描述</h3>
          <p className="issue-description">{issue.desc}</p>
          <h3>活动与评论（{issue.comments.length}）</h3>
          <div className="issue-comments">
            {issue.comments.map((c, i) => (
              <div className="comment" key={i}>
                <Avatar icon="users" color="blue" size="small" />
                <span>
                  <strong>演示成员</strong>
                  <p>{c}</p>
                </span>
              </div>
            ))}
            {!issue.comments.length && <p className="muted">还没有评论</p>}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!issueComment.trim()) return;
              updateIssue(issue.id, {
                comments: [...issue.comments, issueComment.trim()],
              });
              setIssueComment("");
              notify("评论已保存在本地");
            }}
          >
            <label>
              添加评论
              <textarea
                value={issueComment}
                onChange={(e) => setIssueComment(e.target.value)}
                placeholder="写下你的想法…"
                required
              />
            </label>
            <div className="form-actions">
              <Button
                type="submit"
                primary
                icon="send"
                disabled={!issueComment.trim()}
              >
                发表评论
              </Button>
            </div>
          </form>
        </div>
      );
    else if (kind === "agent-edit")
      body = (
        <form
          key={id || "new"}
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const name = String(f.get("name")).trim();
            if (!name) return;
            const patch = {
              name,
              desc: String(f.get("desc")).trim(),
              role: String(f.get("role")).trim(),
              prompt: String(f.get("prompt")),
              group: String(f.get("group")),
            };
            if (a)
              setAgents((xs) =>
                xs.map((x) => (x.id === a.id ? { ...x, ...patch } : x)),
              );
            else {
              const newId = `agent-${crypto.randomUUID()}`;
              setAgents((xs) => [
                ...xs,
                {
                  ...patch,
                  id: newId,
                  icon: String(f.get("icon")),
                  color: "blue",
                  online: false,
                },
              ]);
              go(`/agents/${newId}`);
            }
            close();
            notify("智能体已保存到本地演示数据");
          }}
        >
          <div className="info-banner">
            <Icon name="info" />
            配置仅保存在当前浏览器，不会创建或修改真实 Agent。
          </div>
          <label>
            名称
            <input
              name="name"
              defaultValue={a?.name}
              required
              maxLength={60}
              placeholder="如：前端开发助手"
              autoFocus
            />
          </label>
          <label>
            描述
            <textarea
              name="desc"
              defaultValue={a?.desc}
              placeholder="介绍智能体的能力与用途"
            />
          </label>
          <label>
            角色
            <input
              name="role"
              defaultValue={a?.role || "页面开发、交互实现"}
              required
            />
          </label>
          <div className="form-columns">
            <label>
              分组
              <select name="group" defaultValue={a?.group || "通用智能体"}>
                {[
                  "通用智能体",
                  "开发智能体",
                  "测试智能体",
                  "运营智能体",
                  "SEO 智能体",
                ].map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </select>
            </label>
            <label>
              头像
              <select name="icon" defaultValue={a?.icon || "bot"}>
                {[
                  ["bot", "机器人"],
                  ["code", "代码"],
                  ["palette", "设计"],
                  ["database", "数据"],
                  ["bug", "测试"],
                ].map(([v, text]) => (
                  <option key={v} value={v}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            System Prompt
            <textarea
              name="prompt"
              defaultValue={
                a?.prompt ||
                "你是一位专业的 AI 助手，理解需求后给出清晰的方案，完成实现并验证结果。"
              }
            />
          </label>
          <div className="form-actions">
            <Button onClick={close}>取消</Button>
            <Button primary type="submit">
              保存
            </Button>
          </div>
        </form>
      );
    else if (kind === "issue-create")
      body = (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const title = String(f.get("title")).trim();
            if (!title) return;
            const nextId = String(
              Math.max(...issues.map((i) => Number(i.id))) + 1,
            );
            setIssues((xs) => [
              ...xs,
              {
                id: nextId,
                title,
                desc: String(f.get("desc")),
                project: String(f.get("project")),
                assignee: String(f.get("assignee")),
                status: "todo",
                priority: "P2 - 中",
                comments: [],
              },
            ]);
            setDialog({ kind: "issue", title: `Issue #${nextId}`, id: nextId });
            notify("已创建本地演示 Issue");
          }}
        >
          <label>
            标题
            <input
              name="title"
              required
              maxLength={160}
              autoFocus
              placeholder="要完成什么工作？"
            />
          </label>
          <label>
            描述
            <textarea name="desc" placeholder="补充需求与验收标准" />
          </label>
          <div className="form-columns">
            <label>
              项目
              <select name="project">
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.full}
                  </option>
                ))}
              </select>
            </label>
            <label>
              负责人
              <select name="assignee">
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="form-actions">
            <Button onClick={close}>取消</Button>
            <Button primary type="submit">
              创建演示 Issue
            </Button>
          </div>
        </form>
      );
    else if (["members", "mention", "new-chat", "join-group"].includes(kind))
      body = (
        <div className="selection-list">
          {kind === "new-chat" && (
            <Button
              icon="users"
              onClick={() =>
                setDialog({ kind: "group-create", title: "新建群聊" })
              }
            >
              新建群聊
            </Button>
          )}
          {agents
            .filter((agent) => kind !== "join-group" || agent.id === id)
            .map((agent) => (
              <button
                key={agent.id}
                className="selection-row"
                onClick={() => {
                  if (kind === "mention") {
                    setDraft((s) => `${s}@${agent.name} `);
                    close();
                  } else if (kind === "members" || kind === "join-group") {
                    const has = groupAgents.includes(agent.id);
                    setGroupAgents((xs) =>
                      has
                        ? xs.filter((x) => x !== agent.id)
                        : [...xs, agent.id],
                    );
                    if (has && captain === agent.id) setCaptain("");
                    notify(has ? "已从演示群移除" : "已加入演示群");
                  } else {
                    if (!chats.some((c) => c.id === agent.id))
                      setChats((cs) => [
                        ...cs,
                        {
                          id: agent.id,
                          title: agent.name,
                          icon: agent.icon,
                          color: agent.color,
                          summary: "新的演示会话",
                          time: "现在",
                        },
                      ]);
                    openChat(agent.id);
                    close();
                  }
                }}
              >
                <Avatar icon={agent.icon} color={agent.color} />
                <span>
                  <strong>{agent.name}</strong>
                  <small>{agent.desc}</small>
                </span>
                {["members", "join-group"].includes(kind) && (
                  <span
                    className={`checkbox ${groupAgents.includes(agent.id) ? "checked" : ""}`}
                  >
                    {groupAgents.includes(agent.id) && (
                      <Icon name="check" size={16} />
                    )}
                  </span>
                )}
                {kind === "new-chat" && <Icon name="right" />}
              </button>
            ))}
          {["members", "join-group"].includes(kind) && (
            <div className="form-actions">
              <Button primary onClick={close}>
                完成
              </Button>
            </div>
          )}
        </div>
      );
    else if (kind === "group-create")
      body = (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const name = String(
              new FormData(e.currentTarget).get("name"),
            ).trim();
            if (!name) return;
            const id = crypto.randomUUID();
            setChats((cs) => [
              {
                id: `group-${id}`,
                title: name,
                icon: "users",
                color: "blue",
                summary: "新的演示群聊",
                time: "现在",
              },
              ...cs,
            ]);
            setMessages((ms) => ({ ...ms, [`groups/${id}`]: [] }));
            go(`/chat/groups/${id}`);
            close();
            notify("演示群聊已创建");
          }}
        >
          <label>
            群名称
            <input name="name" required autoFocus maxLength={60} />
          </label>
          <p>新群使用当前演示成员与关联项目设置。</p>
          <div className="form-actions">
            <Button onClick={close}>取消</Button>
            <Button type="submit" primary>
              创建群聊
            </Button>
          </div>
        </form>
      );
    else if (kind === "project-select")
      body = (
        <>
          <p>选择群关联的项目，按加入顺序显示。</p>
          <div className="selection-list">
            {projects.map((p) => (
              <button
                className="selection-row"
                key={p.id}
                onClick={() =>
                  setGroupProjects((xs) =>
                    xs.includes(p.id)
                      ? xs.filter((x) => x !== p.id)
                      : [...xs, p.id],
                  )
                }
              >
                <Avatar icon={p.icon} color={p.color} />
                <span>
                  <strong>{p.full}</strong>
                  <small>{p.desc}</small>
                </span>
                <span
                  className={`checkbox ${groupProjects.includes(p.id) ? "checked" : ""}`}
                >
                  {groupProjects.includes(p.id) && (
                    <Icon name="check" size={16} />
                  )}
                </span>
              </button>
            ))}
          </div>
          <div className="form-actions">
            <Button
              primary
              onClick={() => {
                close();
                notify("关联项目已保存到本地");
              }}
            >
              完成
            </Button>
          </div>
        </>
      );
    else if (kind === "member-menu")
      body = (
        <div className="menu-options">
          <button
            onClick={() => {
              setCaptain(id!);
              close();
              notify("已设为演示群队长");
            }}
          >
            <Icon name="shield" />
            设为队长 {captain === id && <Icon name="check" />}
          </button>
          <button
            onClick={() => {
              openChat(id!);
              close();
            }}
          >
            <Icon name="chat" />
            发起私聊
          </button>
          <button
            className="danger"
            onClick={() => {
              setGroupAgents((xs) => xs.filter((x) => x !== id));
              if (captain === id) setCaptain("");
              close();
              notify("已移出演示群");
            }}
          >
            <Icon name="trash" />
            移出群聊
          </button>
        </div>
      );
    else if (kind === "agent-menu")
      body = (
        <div className="menu-options">
          <button
            onClick={() => {
              go(`/agents/${id}`);
              close();
            }}
          >
            <Icon name="info" />
            查看详情
          </button>
          <button
            onClick={() => {
              openChat(id!);
              close();
            }}
          >
            <Icon name="chat" />
            发起私聊
          </button>
          <button
            onClick={() =>
              setDialog({ kind: "agent-edit", title: "编辑智能体", id })
            }
          >
            <Icon name="edit" />
            编辑配置
          </button>
        </div>
      );
    else if (kind === "chat-menu")
      body = (
        <div className="menu-options">
          <button
            onClick={() =>
              setDialog({ kind: "rename-chat", title: "重命名会话" })
            }
          >
            <Icon name="edit" />
            重命名会话
          </button>
          <button
            onClick={() => {
              setChats((cs) => {
                const c = cs.find((c) => c.id === activeChatId);
                return c ? [c, ...cs.filter((c) => c.id !== activeChatId)] : cs;
              });
              close();
              notify("已置顶此演示会话");
            }}
          >
            <Icon name="pin" />
            置顶会话
          </button>
          <button
            onClick={() => {
              setChats((cs) =>
                cs.map((c) => (c.id === activeChatId ? { ...c, count: 0 } : c)),
              );
              close();
              notify("已标记为已读");
            }}
          >
            <Icon name="check" />
            标记已读
          </button>
        </div>
      );
    else if (kind === "rename-chat")
      body = (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const name = String(
              new FormData(e.currentTarget).get("name"),
            ).trim();
            if (!name) return;
            setChats((cs) =>
              cs.map((c) =>
                c.id === activeChatId ? { ...c, title: name } : c,
              ),
            );
            close();
            notify("演示会话已重命名");
          }}
        >
          <label>
            会话名称
            <input
              name="name"
              defaultValue={selectedChat?.title}
              required
              maxLength={60}
              autoFocus
            />
          </label>
          <div className="form-actions">
            <Button onClick={close}>取消</Button>
            <Button type="submit" primary>
              保存
            </Button>
          </div>
        </form>
      );
    else if (kind === "emoji")
      body = (
        <div className="emoji-grid">
          {[
            "😀",
            "😊",
            "👍",
            "✅",
            "🎉",
            "🤔",
            "🚀",
            "❤️",
            "👏",
            "💡",
            "🙏",
            "👀",
          ].map((emoji) => (
            <button
              key={emoji}
              aria-label={`插入${emoji}`}
              onClick={() => {
                setDraft((s) => s + emoji);
                close();
              }}
            >
              {emoji}
            </button>
          ))}
        </div>
      );
    else if (kind === "context")
      body = (
        <div className="selection-list">
          {issues.slice(0, 5).map((i) => (
            <button
              className="selection-row"
              key={i.id}
              onClick={() => {
                setDraft((s) => `${s} [Issue #${i.id}：${i.title}] `);
                close();
              }}
            >
              <Icon name="file" />
              <span>
                <strong>Issue #{i.id}</strong>
                <small>{i.title}</small>
              </span>
              <Icon name="plus" />
            </button>
          ))}
        </div>
      );
    else if (kind === "bindings")
      body = (
        <>
          <p>授权变更仅保存到当前浏览器。</p>
          {[...tools, ...skills].map((t) => (
            <div className="binding-row" key={t.id}>
              <Avatar icon={t.icon} color={t.color} size="small" />
              <strong>{t.name}</strong>
              <button
                className={`switch ${isBound(t.id) ? "on" : ""}`}
                role="switch"
                aria-label={`授权${t.name}`}
                aria-checked={!!isBound(t.id)}
                onClick={() => toggleBinding(t.id)}
              />
            </div>
          ))}
          <div className="form-actions">
            <Button primary onClick={close}>
              完成
            </Button>
          </div>
        </>
      );
    else if (kind === "project-detail") {
      const p = projects.find((p) => p.id === id)!;
      body = (
        <>
          <div className="flex">
            <Avatar icon={p.icon} color={p.color} size="large" />
            <div>
              <h2>{p.full}</h2>
              <Badge>{p.status}</Badge>
            </div>
          </div>
          <p>{p.desc}</p>
          <h3>项目动态</h3>
          {issues
            .filter((i) => i.project === p.id)
            .map((i) => (
              <button
                key={i.id}
                className="compact-row"
                onClick={() => openIssue(i.id)}
              >
                <Icon name="file" size={18} />#{i.id}　{i.title}
                <Badge tone="blue">{statusLabels[i.status]}</Badge>
              </button>
            ))}
          <div className="form-actions">
            <Button onClick={() => go(`/chat/system/projects/${p.id}`)} primary>
              查看项目号
            </Button>
          </div>
        </>
      );
    } else if (kind === "automation-detail") {
      const au = automations.find((a) => a.id === id)!;
      body = (
        <>
          <div className="flex">
            <Avatar icon={au.icon} color={au.color} size="large" />
            <div>
              <h2>{au.short}</h2>
              <Badge tone={au.status === "异常" ? "pink" : "green"}>
                {au.status}
              </Badge>
            </div>
          </div>
          <p>{au.desc}</p>
          <dl>
            <dt>触发器</dt>
            <dd>
              <Icon name="clock" />
              {au.time}
            </dd>
            <dt>最近结果</dt>
            <dd>{au.result}</dd>
            <dt>投递到</dt>
            <dd>自动化号 · 当前演示工作区</dd>
          </dl>
          <div className="info-banner">
            此处展示原型执行记录，未创建调度或触发真实执行。
          </div>
          <div className="form-actions">
            <Button onClick={() => go("/chat/system/automations")}>
              查看投递信息流
            </Button>
            <Button
              onClick={() => demoAction("手动触发自动化", "run")}
              icon="play"
            >
              运行
            </Button>
          </div>
        </>
      );
    } else if (kind === "tool-config")
      body = (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const fields = new FormData(e.currentTarget);
            try {
              const u = new URL(String(fields.get("url")));
              if (!["https:", "http:"].includes(u.protocol)) throw new Error();
            } catch {
              notify("请输入有效的 HTTP / HTTPS 地址");
              return;
            }
            setToolDrafts((ds) => ({
              ...ds,
              [id || "github"]: {
                name: String(fields.get("name")),
                url: String(fields.get("url")),
                ref: String(fields.get("ref")),
                transport: String(fields.get("transport")),
              },
            }));
            close();
            notify("已保存本地配置草稿，未向上游提交");
          }}
        >
          <div className="info-banner">
            仅编辑演示草稿。请勿在此输入真实密钥。
          </div>
          <label>
            名称
            <input
              name="name"
              defaultValue={
                toolDrafts[id || "github"]?.name ||
                tools.find((t) => t.id === id)?.name ||
                "GitHub MCP"
              }
              required
            />
          </label>
          <label>
            连接方式
            <select
              name="transport"
              defaultValue={
                toolDrafts[id || "github"]?.transport || "HTTP（SSE）"
              }
            >
              <option>HTTP（SSE）</option>
              <option>stdio</option>
            </select>
          </label>
          <label>
            服务地址
            <input
              type="url"
              name="url"
              defaultValue={
                toolDrafts[id || "github"]?.url || "https://api.github.com/mcp"
              }
              required
            />
          </label>
          <label>
            凭证引用
            <input
              name="ref"
              defaultValue={toolDrafts[id || "github"]?.ref}
              placeholder="如：workspace/github-token（不要输入密钥）"
            />
          </label>
          <div className="form-actions">
            <Button onClick={close}>取消</Button>
            <Button type="submit" primary>
              保存草稿
            </Button>
          </div>
        </form>
      );
    else if (kind === "skill-content" || kind === "skill-edit")
      body = (
        <>
          <div className="info-banner">
            以下为原型演示内容，尚未读取真实技能文件。
          </div>
          {kind === "skill-edit" ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const content = String(
                  new FormData(e.currentTarget).get("content"),
                );
                setSkillDrafts((ds) => ({
                  ...ds,
                  [id || "playwright-cli"]: content,
                }));
                close();
                notify("技能草稿已保存在本地，不修改真实 Skill");
              }}
            >
              <label>
                SKILL.md
                <textarea
                  name="content"
                  className="code-editor"
                  defaultValue={
                    skillDrafts[id || "playwright-cli"] ||
                    "---\nname: playwright-cli\ndescription: 页面测试与自动化工作流\n---\n\n# Playwright CLI\n\n1. 理解用户的测试目标\n2. 打开页面并检查结构\n3. 定位元素并执行操作\n4. 根据断言检查结果\n5. 输出测试报告"
                  }
                />
              </label>
              <div className="form-actions">
                <Button primary type="submit">
                  保存演示
                </Button>
              </div>
            </form>
          ) : (
            <pre className="skill-content">
              {skillDrafts[id || "playwright-cli"] ||
                "---\nname: playwright-cli\ndescription: 页面测试与自动化工作流\n---\n\n# Playwright CLI\n\n## 工作流程\n1. 理解用户的测试目标。\n2. 打开页面并检查页面结构。\n3. 定位元素并执行点击、输入等操作。\n4. 根据断言检查页面状态与执行结果。\n5. 输出可复现的测试报告。\n\n## 运行环境\nNode.js >= 18\nPlaywright CLI >= 1.40\nChromium / Firefox / WebKit"}
            </pre>
          )}
        </>
      );
    else if (kind === "connection")
      body = (
        <Empty
          icon="unplug"
          title="尚未连接真实后端"
          subtitle="当前版本用于查看页面和交互。接入 Multica 后才能发起连接测试并展示真实结果。"
        >
          <Button onClick={close}>知道了</Button>
        </Empty>
      );
    else if (kind === "settings")
      body = (
        <>
          <div className="info-banner">
            <Icon name="info" />
            Agent Chat Dots · 微信 PC 风格交互原型
          </div>
          <label>
            发送消息
            <select
              value={preferences.enterSend ? "enter" : "button"}
              onChange={(e) =>
                setPreferences((p) => ({
                  ...p,
                  enterSend: e.target.value === "enter",
                }))
              }
            >
              <option value="enter">Enter 发送，Shift + Enter 换行</option>
              <option value="button">点击发送按钮（Enter 换行）</option>
            </select>
          </label>
          <label>
            列表密度
            <select
              value={preferences.compact ? "compact" : "normal"}
              onChange={(e) =>
                setPreferences((p) => ({
                  ...p,
                  compact: e.target.value === "compact",
                }))
              }
            >
              <option value="normal">标准</option>
              <option value="compact">紧凑</option>
            </select>
          </label>
          <label>
            视觉主题
            <select
              value={preferences.theme}
              onChange={(e) =>
                setPreferences((p) => ({ ...p, theme: e.target.value }))
              }
            >
              <option value="wechat">微信 · 默认</option>
              <option value="qq">QQ · 浅蓝明快</option>
              <option value="whatsapp">WhatsApp · 青绿沉稳</option>
            </select>
          </label>
          <p>
            三套主题共用同一布局与组件，仅切换设计令牌：背景、主色、气泡、选中态与圆角。
          </p>
          <div className="form-actions">
            <Button primary onClick={close}>
              完成
            </Button>
          </div>
        </>
      );
    else if (kind === "states")
      body = (
        <>
          <p>检查当前页面在不同数据状态下的交互。切换页面后恢复正常。</p>
          <div className="menu-options">
            {[
              ["normal", "正常"],
              ["loading", "加载中"],
              ["empty", "空状态"],
              ["error", "错误状态"],
            ].map(([id, title]) => (
              <button
                key={id}
                onClick={() => {
                  setPreviewState(id);
                  close();
                }}
              >
                <Icon
                  name={
                    id === "normal"
                      ? "check"
                      : id === "loading"
                        ? "loader"
                        : id === "empty"
                          ? "folder"
                          : "alert"
                  }
                />
                {title}
                {previewState === id && <Icon name="check" />}
              </button>
            ))}
          </div>
        </>
      );
    else if (kind === "create-via-chat")
      body = (
        <>
          <p>
            新建项目与自动化使用智能体对话发起。当前原型可演示需求输入流程。
          </p>
          <label>
            需求
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="描述你想创建的项目或自动化…"
            />
          </label>
          <div className="form-actions">
            <Button onClick={close}>取消</Button>
            <Button
              primary
              disabled={!draft.trim()}
              onClick={() => {
                pendingDraft.current = draft;
                openChat("product");
                close();
                notify("需求已带入产品助手会话（仅演示）");
              }}
            >
              前往对话
            </Button>
          </div>
        </>
      );
    else if (kind === "deliveries")
      body = (
        <>
          <p>选择在自动化号中查看的投递来源。</p>
          {automations.map((au) => (
            <label className="check-label" key={au.id}>
              <input
                type="checkbox"
                checked={deliverySources.includes(au.id)}
                onChange={(e) =>
                  setDeliverySources((xs) =>
                    e.target.checked
                      ? [...xs, au.id]
                      : xs.filter((id) => id !== au.id),
                  )
                }
              />
              {au.short}
            </label>
          ))}
          <div className="info-banner">
            勾选结果影响本地信息流，尚未修改后台订阅。
          </div>
          <div className="form-actions">
            <Button
              primary
              onClick={() => {
                close();
                notify("投递设置预览完成");
              }}
            >
              完成
            </Button>
          </div>
        </>
      );
    else if (kind === "squads")
      body = (
        <>
          <div className="info-banner">
            小队是 Multica 的原生协作对象，原型中仅展示成员结构。
          </div>
          {["前端小队", "测试小队"].map((name, i) => (
            <Card key={name} title={name}>
              <div className="flex">
                {agents.slice(i ? 4 : 2, i ? 6 : 4).map((a) => (
                  <button
                    className="member full-button"
                    key={a.id}
                    onClick={() => go(`/agents/${a.id}`)}
                  >
                    <Avatar icon={a.icon} color={a.color} size="small" />
                    {a.name}
                  </button>
                ))}
              </div>
            </Card>
          ))}
        </>
      );
    else if (kind === "usage-detail")
      body = (
        <>
          <p>{a?.name} 的用量趋势（演示数据）</p>
          <TokenChart count={7} weekly={false} />
          <Button icon="download" onClick={exportUsage}>
            导出 CSV
          </Button>
        </>
      );
    else
      body = (
        <>
          <div className="info-banner">
            <Icon name="info" />
            原型演示 · 未连接 Multica API
          </div>
          {id === "run" ? (
            <>
              <Badge tone="blue">执行中 · 演示记录</Badge>
              <pre className="run-log">
                {
                  "10:01:00  已接收需求\n10:01:02  读取项目上下文\n10:01:08  分析页面组件结构\n10:01:12  准备实现方案\n\n此处为原型日志示例，未创建真实执行。"
                }
              </pre>
              <Button
                onClick={() => {
                  close();
                  notify("演示执行已取消，未影响真实任务");
                }}
              >
                取消演示执行
              </Button>
            </>
          ) : id === "file" ? (
            <>
              <div className="file-preview">
                <Icon name="file" size={70} />
                <h2>{title}</h2>
                <p>
                  文件卡片与预览交互已实现；原型中不包含示例文件的真实内容。
                </p>
              </div>
            </>
          ) : id === "pr" ? (
            <>
              <h3>feat: 优化首页 Hero 区域的视觉与交互效果</h3>
              <p>Pull Request #256 · feature/hero-redesign</p>
              <pre className="run-log">
                {
                  "演示变更摘要\n+ 28 additions\n- 6 deletions\n4 files changed\n\n此记录用于展示 PR 卡片，不指向真实 PR。"
                }
              </pre>
            </>
          ) : (
            <>
              <h3>{title}</h3>
              <p>
                此区域已接通前端入口。真实工具结果、权限、活动与资源将在后续接入固定版本
                Multica API 后展示。
              </p>
              {id === "activity" && (
                <ActivityList onOpen={() => demoAction("执行日志", "run")} />
              )}
            </>
          )}
        </>
      );
    return (
      <Modal
        title={title}
        wide={kind === "issue" || kind === "skill-content"}
        onClose={close}
      >
        {body}
      </Modal>
    );
  }
  function renderContent() {
    if (previewState !== "normal")
      return (
        <div className="state-preview">
          {previewState === "loading" ? (
            <>
              <Icon name="loader" size={44} className="spin" />
              <h2>正在加载…</h2>
              <p>加载状态预览</p>
              <Button onClick={() => setPreviewState("normal")}>
                结束预览
              </Button>
            </>
          ) : (
            <Empty
              icon={previewState === "error" ? "alert" : "folder"}
              title={
                previewState === "error" ? "暂时无法加载" : "这里还没有内容"
              }
              subtitle={
                previewState === "error"
                  ? "错误状态预览。你的本地数据已保留。"
                  : "空状态预览。试试调整筛选或创建第一条记录。"
              }
            >
              <Button
                primary
                icon={previewState === "error" ? "refresh" : "back"}
                onClick={() => setPreviewState("normal")}
              >
                {previewState === "error" ? "重新加载" : "恢复演示数据"}
              </Button>
            </Empty>
          )}
        </div>
      );
    if (module === "chat") return renderChat();
    if (module === "agents") return renderAgent();
    if (module === "tools") return renderTools();
    if (module === "workspace") return renderWorkspace();
    if (module === "runtimes") return renderRuntimes();
    if (module === "statistics") return renderStatistics();
    return (
      <Empty title="页面不存在">
        <Button onClick={() => go("/chat/groups/fruit")}>返回聊天</Button>
      </Empty>
    );
  }
  return (
    <div
      className={`app-shell theme-${preferences.theme} ${preferences.compact ? "compact" : ""} module-${module} ${mobileSidebar ? "mobile-list-open" : ""}`}
    >
      <nav className="primary-nav" aria-label="主导航">
        <div className="traffic-lights">
          <i />
          <i />
          <i />
        </div>
        <button
          className="profile-button"
          aria-label="个人设置"
          onClick={() => setDialog({ kind: "settings", title: "设置" })}
        >
          <Avatar color="slate" name="S" />
          <i />
        </button>
        <button
          className="mobile-list-button"
          aria-label="展开或收起列表"
          aria-expanded={mobileSidebar}
          onClick={() => setMobileSidebar((s) => !s)}
        >
          <Icon name="layers" size={21} />
          <span>列表</span>
        </button>
        <div className="nav-items">
          {nav.map(([id, title, icon]) => (
            <button
              key={id}
              className={module === id ? "active" : ""}
              aria-current={module === id ? "page" : undefined}
              onClick={() => {
                const defaults: Record<string, string> = {
                  chat: "/chat/groups/fruit",
                  agents: "/agents",
                  tools: "/tools/mcp",
                  workspace: "/workspace/projects",
                  runtimes: "/runtimes/Claude",
                  statistics: "/statistics/usage",
                };
                setTab("mcp");
                go(defaults[id]);
              }}
            >
              <Icon name={icon} size={26} />
              <span>{title}</span>
            </button>
          ))}
        </div>
        <div className="nav-bottom">
          <button
            className="demo-tag"
            onClick={() => setDialog({ kind: "states", title: "原型状态预览" })}
          >
            演示
          </button>
          <button
            onClick={() => setDialog({ kind: "settings", title: "设置" })}
          >
            <Icon name="settings" size={25} />
            <span>设置</span>
          </button>
        </div>
      </nav>
      {renderSidebar()}
      <main id="main-content">{renderContent()}</main>
      {renderDialog()}
      {toast && (
        <div className="toast" role="status">
          <Icon name="info" size={18} />
          {toast}
        </div>
      )}
    </div>
  );
}
function ActivityList({ onOpen }: { onOpen: () => void }) {
  return (
    <div className="activity-list">
      {[
        ["chat", "私聊对话", "实现一个响应式导航栏", "今天 14:30"],
        ["file", "关联 Issue", "#325 优化首页加载性能", "今天 11:20"],
        ["play", "执行 Run", "Run #20250108–001　成功", "今天 10:05"],
        ["file", "执行结果", "首页组件开发完成", "昨天 18:40"],
      ].map(([icon, type, title, time]) => (
        <button key={title} onClick={onOpen}>
          <span className="activity-icon">
            <Icon name={icon} size={16} />
          </span>
          <small>{type}</small>
          <span>{title}</span>
          <time>{time}</time>
        </button>
      ))}
    </div>
  );
}
function TokenChart({ count, weekly }: { count: number; weekly: boolean }) {
  const length = weekly ? Math.ceil(count / 7) : Math.min(count, 31);
  return (
    <div
      className="token-chart"
      role="img"
      aria-label={`演示 Token 用量趋势，${count} 天，按${weekly ? "周" : "天"}统计`}
    >
      <div className="chart-y">
        <span>1,200,000</span>
        <span>900,000</span>
        <span>600,000</span>
        <span>300,000</span>
        <span>0</span>
      </div>
      <div className="bars-area">
        <div className="grid-lines">
          <i />
          <i />
          <i />
          <i />
          <i />
        </div>
        <div className="bars">
          {Array.from({ length }, (_, i) => {
            const height = 28 + ((i * 17 + (i % 5) * 9) % 53);
            return (
              <div className="bar-column" key={i}>
                <div
                  className="bar"
                  style={{ height: `${height}%` }}
                  title={`演示${weekly ? "第" + (i + 1) + "周" : "10-" + String(i + 1).padStart(2, "0")}：${height * 12000} Tokens`}
                >
                  <i />
                  <b />
                </div>
              </div>
            );
          })}
        </div>
        <div className="chart-x">
          {Array.from({ length: Math.min(length, 7) }, (_, i) => (
            <span key={i}>
              {weekly
                ? `第 ${i + 1} 周`
                : `10-${String(Math.round((i * (length - 1)) / Math.max(Math.min(length, 7) - 1, 1)) + 1).padStart(2, "0")}`}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <PrototypeApp />
  </React.StrictMode>,
);
