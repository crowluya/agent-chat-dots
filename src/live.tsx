import { nativeEvents } from "./native-events";
import { multicaClient, legacyMulticaContext } from "./multica-client";
import {
  managementSession,
  readManagementSession,
  activateManagementSession,
  managementClient,
  can,
  storageKey,
  type ManagementClient,
} from "./management-client";
import { beginSessionChange, sameSession } from "./browser-session";
import { applicationRequest } from "./app-transport";
import type {
  LoginOptions,
  ManagementSession,
  Capabilities,
  AgentProfile,
  Project as ManagedProject,
  Identity,
} from "../contracts/management/index";
import { LanguageSelect } from "./language-select";
import { ThemeSelect } from "./theme-select";
import { useSyncExternalStore } from "react";
import { getLocale, subscribeLocale } from "./i18n.ts";
import { loadUserTheme } from "./theme.ts";
import { t as translate } from "./i18n.ts";
import { AttachmentCacheProvider } from "./attachment-cache-provider";
import { ChatHistorySync } from "./chat-history-sync-provider";
import { ChatCacheProvider } from "./chat-cache-provider";
import { chatDiskOwner, createChatDisk } from "./chat-disk";
import {
  createChatSessionCache,
  rememberedChatPath,
} from "./chat-session-cache";
import { AgentAvatarProvider } from "./agent-avatar";
import { MobilePages } from "./mobile-pages";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { Avatar, Button, Empty, Icon, IconButton, Modal } from "./ui";
import {
  api,
  errorText,
  jsonBody,
  type User,
  type Workspace,
  type Agent,
  type Project,
  type Runtime,
  type NativeEvent,
} from "./api";
import { LiveChat } from "./live-chat";
import { useOrcaUnread, type OrcaUnreadState } from "./orca-unread";
import { RemoteDesktopProvider } from "./remote-desktop-sessions";
import { LiveModules } from "./live-modules";
import "./live.css";
import "./autopilot-account.css";
import "./group-settings.css";
import "./group-room.css";
import "./desktop-chat.css";
import "./inline-composer.css";
import "./chat-message-layout.css";
import "./chat-history-navigation.css";
import "./quota.css";
import "./context-usage.css";
import "./chat-working.css";
import "./compact-issues.css";
import "./remote-desktop.css";
import "./file-explorer.css";

export type AppContext = {
  management: {
    client: ManagementClient;
    capabilities: Capabilities;
    agents: AgentProfile[];
    projects: ManagedProject[];
  };
  projectViewed?: (id: string, at: string) => void;
  orcaUnread: OrcaUnreadState;
  user: User;
  workspace: Workspace;
  agents: Agent[];
  projects: Project[];
  runtimes: Runtime[];
  event: NativeEvent | null;
  connected: boolean;
  dataVersion: number;
  refresh: () => Promise<void>;
  go: (path: string) => void;
  notify: (message: string) => void;
};
const navigation = [
  ["chat", "聊天", "chat", "/chat"],
  ["agents", "智能体", "bot", "/agents"],
  ["files", "文件", "folder", "/files"],
  ["tools", "工具", "plug", "/tools/mcp"],
  ["workspace", "工作台", "workspace", "/workspace/projects"],
  ["runtimes", "运行时", "runtime", "/runtimes"],
  ["statistics", "统计", "chart", "/statistics/quota"],
];

function Login({ onLogin }: { onLogin: (user: User) => void }) {
  const [method, setMethod] = useState<"email" | "pat">("email");
  const [email, setEmail] = useState(""),
    [code, setCode] = useState(""),
    [token, setToken] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [sent, setSent] = useState(false),
    [cooldown, setCooldown] = useState(0);
  const [server, setServer] = useState("");
  const [loginOptions, setLoginOptions] = useState<LoginOptions | null>(null);
  useEffect(() => {
    void api<{ server: string; login: LoginOptions }>("/app/config")
      .then((c) => {
        setServer(c.server);
        setLoginOptions(c.login);
        if (!c.login.emailCode) setMethod("pat");
      })
      .catch((e) => setError(errorText(e)));
  }, []);
  useEffect(() => {
    if (!cooldown) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="login-page">
      <div className="login-art">
        <div className="login-mark">
          <Icon name="chat" size={52} />
        </div>
        <h1>Agent Chat Dots</h1>
        <p>{translate("把协作，放回对话里。")}</p>
        <div className="login-bubbles">
          <span>{translate("智能体 · 项目 · 任务")}</span>
          <span>{translate("一个工作区，有序协作")}</span>
        </div>
      </div>
      <section className="login-card">
        <LanguageSelect />
        <Avatar color="blue" />
        <h2>
          {loginOptions
            ? translate(loginOptions.title)
            : translate("正在加载…")}
        </h2>
        <p>{translate("登录后继续你的聊天与项目协作")}</p>
        <div className="login-tabs">
          {loginOptions?.emailCode && (
            <button
              className={method === "email" ? "active" : ""}
              onClick={() => {
                setMethod("email");
                setError("");
              }}
            >
              {translate("邮箱验证码")}
            </button>
          )}
          <button
            className={method === "pat" ? "active" : ""}
            onClick={() => {
              setMethod("pat");
              setError("");
            }}
          >
            {loginOptions?.tokenLabel || translate("访问令牌")}
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const result = await api<{ user: User }>(
                method === "pat" ? "/app/login/pat" : "/app/login/verify-code",
                undefined,
                jsonBody(method === "pat" ? { token } : { email, code }),
              );
              setToken("");
              onLogin(result.user);
            });
          }}
        >
          {method === "email" ? (
            <>
              <label>
                {translate("邮箱")}
                <input
                  required
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
              <label>
                {translate("验证码")}
                <div className="code-input">
                  <input
                    required
                    value={code}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                  />
                  <Button
                    disabled={busy || cooldown > 0 || !email.includes("@")}
                    onClick={() =>
                      void run(async () => {
                        await api(
                          "/app/login/send-code",
                          undefined,
                          jsonBody({ email }),
                        );
                        setSent(true);
                        setCooldown(60);
                      })
                    }
                  >
                    {cooldown ? `${cooldown}s` : translate("发送验证码")}
                  </Button>
                </div>
              </label>
              {sent && (
                <small role="status">
                  {translate("验证码已发送，请查看邮箱。")}
                </small>
              )}
            </>
          ) : (
            <>
              <label>
                {loginOptions?.tokenLabel}
                <input
                  required
                  type="password"
                  value={token}
                  autoComplete="off"
                  onChange={(e) => setToken(e.target.value)}
                  placeholder={
                    loginOptions ? translate(loginOptions.tokenPlaceholder) : ""
                  }
                />
              </label>
              <small>{loginOptions && translate(loginOptions.tokenHelp)}</small>
            </>
          )}
          {error && (
            <p className="inline-error" role="alert">
              {translate(error)}
            </p>
          )}
          <Button
            type="submit"
            primary
            disabled={busy || !loginOptions}
            icon={busy ? "loader" : "right"}
          >
            {busy ? translate("正在连接…") : translate("登录并继续")}
          </Button>
        </form>
        <div className="login-server">
          <Icon name="lock" size={14} />
          <span>{server}</span>
        </div>
      </section>
    </div>
  );
}

export function LiveApp() {
  useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  const [user, setUser] = useState<User | null>(null),
    [checking, setChecking] = useState(true);
  const [sessionCheckError, setSessionCheckError] = useState("");
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]),
    [workspaceID, setWorkspaceID] = useState("");
  const [data, setData] = useState<{
    agents: Agent[];
    projects: Project[];
    runtimes: Runtime[];
  }>({ agents: [], projects: [], runtimes: [] });
  const [managementInfo, setManagementInfo] =
    useState<ManagementSession | null>(null);
  const management = useMemo(
    () =>
      managementInfo
        ? {
            client: managementClient({
              ...managementInfo.identity,
              scopeId: workspaceID,
            }),
            capabilities: managementInfo.capabilities,
          }
        : null,
    [managementInfo, workspaceID],
  );
  const hasExtensions =
    !!management && can(management.capabilities, "extensions.multica");
  const orcaUnread = useOrcaUnread(
    user && workspaceID && hasExtensions ? management?.client.context : undefined,
  );
  const chatIdentity = management
    ? JSON.stringify(management.client.context)
    : "";
  const chatCache = useMemo(() => {
    let storage: Storage | undefined;
    try {
      storage = sessionStorage;
    } catch {}
    if (!management || !workspaceID) return createChatSessionCache();
    const owner = chatDiskOwner(management.client.context);
    return createChatSessionCache(
      owner,
      storage,
      Date.now,
      createChatDisk(owner),
    );
  }, [chatIdentity]);
  const [core, setCore] = useState<{
    agents: AgentProfile[];
    projects: ManagedProject[];
  }>({ agents: [], projects: [] });
  const [dataScope, setDataScope] = useState("");
  const [path, setPath] = useState(location.hash.slice(1) || "/chat");
  const [error, setError] = useState(""),
    [toast, setToast] = useState(""),
    [settings, setSettings] = useState(false),
    [mobileList, setMobileList] = useState(false);
  const [event, setEvent] = useState<NativeEvent | null>(null),
    [connected, setConnected] = useState(false),
    [dataVersion, setDataVersion] = useState(0);
  const [loading, setLoading] = useState(false);
  const notify = useCallback((text: string) => setToast(text), []);
  const go = useCallback((next: string) => {
    // Update the local route in the click transaction; waiting for hashchange
    // leaves the previous room's editor active until another browser task.
    setPath(next);
    location.hash = next;
    setMobileList(false);
  }, []);
  const workspaceRef = useRef(workspaceID);
  workspaceRef.current = workspaceID;
  const userRef = useRef(user?.id);
  userRef.current = user?.id;
  const workspace = workspaces.find((w) => w.id === workspaceID);
  const module = path.split("/")[1] || "chat";
  const detail =
    (module === "chat" && path.split("?")[0] !== "/chat") ||
    (module === "agents" && path.split("/").filter(Boolean).length > 1) ||
    (module === "runtimes" && path.split("/").filter(Boolean).length > 1);
  useEffect(() => {
    if (
      !user ||
      !workspaceID ||
      !/^\/(tools|workspace|runtimes|statistics)\//.test(path)
    )
      return;
    if (!management) return;
    const key = storageKey(management.client.context, "mobile", "recent");
    try {
      const old = JSON.parse(localStorage.getItem(key) || "[]");
      localStorage.setItem(
        key,
        JSON.stringify(
          [path, ...old.filter((p: string) => p !== path)].slice(0, 30),
        ),
      );
    } catch {}
  }, [path, user?.id, workspaceID]);
  useEffect(() => {
    const root = document.documentElement;
    const viewport = window.visualViewport;
    let frame = 0;
    const update = () => {
      frame = 0;
      const visible = viewport && viewport.scale === 1 && viewport.height > 0;
      const offset = visible ? Math.max(0, viewport.offsetTop) : 0;
      const top = Math.ceil(offset);
      const bottom = Math.floor(
        visible ? offset + viewport.height : window.innerHeight,
      );
      const height = Math.max(1, bottom - top);
      root.style.setProperty("--app-viewport-top", `${top}px`);
      root.style.setProperty("--app-height", `${height}px`);
      root.toggleAttribute("data-compact-chat-viewport", height <= 430);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    // iOS can pan the visible viewport while focusing an editor.
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("pageshow", schedule);
    return () => {
      cancelAnimationFrame(frame);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("pageshow", schedule);
      root.style.removeProperty("--app-viewport-top");
      root.style.removeProperty("--app-height");
      root.removeAttribute("data-compact-chat-viewport");
    };
  }, []);
  useEffect(() => {
    const h = () => setPath(location.hash.slice(1) || "/chat");
    window.addEventListener("hashchange", h);
    return () => window.removeEventListener("hashchange", h);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 5000);
    return () => clearTimeout(t);
  }, [toast]);
  const acceptWorkspaces = useCallback(
    (result: ManagementSession, userID: string) => {
      setManagementInfo(result);
      setWorkspaces(result.scopes);
      let saved: string | null = null;
      try {
        saved = localStorage.getItem(
          JSON.stringify([result.identity.connectionId, userID, "workspace"]),
        );
      } catch {}
      setWorkspaceID((current) =>
        result.scopes.some((w) => w.id === current)
          ? current
          : result.scopes.some((w) => w.id === saved)
            ? saved!
            : result.scopes.length === 1
              ? result.scopes[0].id
              : "",
      );
    },
    [],
  );
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const reset = () => {
      beginSessionChange();
      setManagementInfo(null);
      setUser(null);
      setDataScope("");
      setData({ agents: [], projects: [], runtimes: [] });
      setWorkspaces([]);
      setWorkspaceID("");
      setConnected(false);
    };
    const expired = () => {
      reset();
      setSessionCheckError("");
      setChecking(false);
    };
    const changed = () => {
      reset();
      setChecking(true);
      setRestoreAttempt((n) => n + 1);
    };
    window.addEventListener("agent-chat:auth-expired", expired);
    window.addEventListener("agent-chat:session-changed", changed);
    setChecking(true);
    setSessionCheckError("");
    // Both reads retain the current epoch until BOTH finish. Installing the
    // management identity early would invalidate the concurrent user read.
    Promise.all([
      applicationRequest<{ user: User; identity?: Identity }>(
        "/app/session",
        undefined,
        undefined,
        undefined,
        "GET",
        controller.signal,
      ),
      readManagementSession(controller.signal),
    ])
      .then(([r, session]) => {
        if (active) {
          if (
            session.identity.principalId !== r.user.id ||
            (r.identity &&
              (r.identity.connectionId !== session.identity.connectionId ||
                r.identity.principalId !== session.identity.principalId ||
                r.identity.generation !== session.identity.generation))
          )
            throw Error("登录状态已变化，请重试连接。");
          activateManagementSession(session);
          acceptWorkspaces(session, r.user.id);
          setUser(r.user);
          setChecking(false);
        }
      })
      .catch((e) => {
        if (!active || controller.signal.aborted || e.status === 409) return;
        if (e.status === 401) setChecking(false);
        else setSessionCheckError(errorText(e));
      });
    return () => {
      active = false;
      controller.abort();
      window.removeEventListener("agent-chat:auth-expired", expired);
      window.removeEventListener("agent-chat:session-changed", changed);
    };
  }, [restoreAttempt, acceptWorkspaces]);
  useEffect(() => {
    if (user) loadUserTheme(user.id);
  }, [user]);
  const loadWorkspaces = useCallback(async () => {
    if (!user) return;
    const result = await managementSession();
    if (userRef.current !== user.id) return;
    acceptWorkspaces(result, user.id);
  }, [user, acceptWorkspaces]);
  useEffect(() => {
    if (!managementInfo)
      void loadWorkspaces().catch((e) => setError(errorText(e)));
  }, [loadWorkspaces, managementInfo]);
  const refresh = useCallback(async () => {
    if (!workspaceID || !management) return;
    const scope = workspaceID,
      actor = user?.id;
    const identity = management.client.context;
    const bootstrap = await management.client.bootstrap();
    const extensions = can(bootstrap.capabilities, "extensions.multica");
    const extension = extensions
      ? await multicaClient(management.client.context).bootstrap()
      : undefined;
    if (
      workspaceRef.current !== scope ||
      userRef.current !== actor ||
      !sameSession(identity)
    )
      return;
    setManagementInfo((current) =>
      current &&
      current.identity.generation === bootstrap.context.generation &&
      JSON.stringify(current.capabilities) !==
        JSON.stringify(bootstrap.capabilities)
        ? { ...current, capabilities: bootstrap.capabilities }
        : current,
    );
    const core = { agents: bootstrap.agents, projects: bootstrap.projects };
    const data = legacyMulticaContext(bootstrap, extension);
    chatCache.shell.set("workspace", { core, data });
    setCore(core);
    setData(data);
    setDataScope(scope);
    setDataVersion((v) => v + 1);
  }, [workspaceID, user?.id, management, chatCache]);
  useEffect(() => {
    setData({ agents: [], projects: [], runtimes: [] });
    setError("");
    setEvent(null);
    if (!workspaceID || !user) return;
    localStorage.setItem(
      JSON.stringify([
        managementInfo?.identity.connectionId || "",
        user.id,
        "workspace",
      ]),
      workspaceID,
    );
    setLoading(true);
    let active = true;
    let completed = false;
    // Permissions and scopes are already server-confirmed. Restore only display
    // data, never cached capabilities, while the remote bootstrap reconciles.
    void chatCache.ready.then(() => {
      if (!active || completed) return;
      const saved = chatCache.shell.get("workspace");
      if (!saved) return;
      setCore(saved.core);
      setData(saved.data);
      setDataScope(workspaceID);
    });
    void refresh()
      .then(() => {
        completed = true;
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [workspaceID, user, refresh]);
  useEffect(() => {
    if (
      !workspaceID ||
      !user ||
      !management ||
      !can(management.capabilities, "resources.events")
    )
      return;
    let active = true;
    const identity = management!.client.context;
    const source = new EventSource(
      `/app/management/events?workspace_id=${encodeURIComponent(workspaceID)}&generation=${encodeURIComponent(identity.generation)}`,
    );
    let reconcile: ReturnType<typeof setTimeout> | undefined;
    source.onmessage = (e) => {
      if (!active || !sameSession(identity)) return;
      try {
        const frame = JSON.parse(e.data);
        if (
          frame.context?.connectionId !== identity.connectionId ||
          frame.context?.principalId !== identity.principalId ||
          frame.context?.scopeId !== identity.scopeId ||
          frame.context?.generation !== identity.generation
        )
          return;
        if (frame.type === "connection.ready") {
          setConnected(true);
          setDataVersion((v) => v + 1);
        } else if (frame.type === "resource.changed") {
          setDataVersion((v) => v + 1);
          if (["agent", "project"].includes(frame.resource?.kind)) {
            clearTimeout(reconcile);
            reconcile = setTimeout(() => void refresh().catch(() => {}), 350);
          }
        } else if (frame.type === "extension.event" && hasExtensions) {
          const event = frame.event as NativeEvent;
          nativeEvents.publish(identity, event);
          if (event.type !== "task:message") setEvent(event);
          if (/^(inbox|skill|autopilot|squad|pull_request):/.test(event.type))
            setDataVersion((v) => v + 1);
          if (
            /^runtime:/.test(event.type) ||
            /^task:(completed|failed|cancelled)$/.test(event.type)
          ) {
            clearTimeout(reconcile);
            reconcile = setTimeout(() => void refresh().catch(() => {}), 350);
          }
        }
      } catch {}
    };
    source.onerror = () => {
      if (active && sameSession(identity)) setConnected(false);
    };

    return () => {
      active = false;
      source.close();
      clearTimeout(reconcile);
      setConnected(false);
    };
  }, [workspaceID, user, refresh, hasExtensions]);
  useEffect(() => {
    if (!management || !workspaceID || !user) return;
    const focus = () => {
      setDataVersion((v) => v + 1);
      void refresh().catch(() => {});
    };
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [management, workspaceID, user, refresh]);
  useEffect(() => {
    if (
      management &&
      !hasExtensions &&
      !/^\/(agents|workspace\/(issues|projects))/.test(path)
    )
      go("/workspace/issues");
  }, [management, hasExtensions, path, go]);
  if (checking)
    return (
      <div
        className="app-loading"
        role={sessionCheckError ? "alert" : "status"}
      >
        <Icon name={sessionCheckError ? "alert" : "loader"} size={30} />
        <span>
          {translate(
            sessionCheckError
              ? "暂时无法确认登录状态，请重试连接。"
              : "正在恢复会话…",
          )}
        </span>
        {sessionCheckError && (
          <Button onClick={() => setRestoreAttempt((n) => n + 1)}>
            {translate("重试连接")}
          </Button>
        )}
      </div>
    );
  if (!user)
    return (
      <Login
        onLogin={(u) => {
          setError("");
          setDataScope("");
          setWorkspaces([]);
          setWorkspaceID("");
          setData({ agents: [], projects: [], runtimes: [] });
          setEvent(null);
          setUser(u);
        }}
      />
    );
  if (!workspace)
    return (
      <div className="workspace-pick">
        <div className="login-mark">
          <Icon name="workspace" size={36} />
        </div>
        <h1>{translate("选择工作区")}</h1>
        <p>
          {translate("你好，")}
          {user.name}
          {translate("。选择一个工作区开始协作。")}
        </p>
        <div>
          {workspaces.map((w) => (
            <button
              className="workspace-choice"
              key={w.id}
              onClick={() => {
                setWorkspaceID(w.id);
                go("/chat");
              }}
            >
              <Avatar name={w.name} />
              <span>
                <strong>{w.name}</strong>
                <small>{w.slug}</small>
              </span>
              <Icon name="right" />
            </button>
          ))}
        </div>
        {error && (
          <p className="inline-error" role="alert">
            {translate(error)}
          </p>
        )}
        <Button
          icon="refresh"
          onClick={() =>
            void loadWorkspaces().catch((e) => setError(errorText(e)))
          }
        >
          {translate("刷新工作区")}
        </Button>
        <Button
          onClick={() =>
            void api("/app/session", undefined, { method: "DELETE" }).then(() =>
              setUser(null),
            )
          }
        >
          {translate("退出登录")}
        </Button>
      </div>
    );
  if (!management)
    return <div role="status">{translate("正在加载工作区…")}</div>;
  const ctx: AppContext = {
    management: { ...management, ...core },
    orcaUnread,
    projectViewed: hasExtensions
      ? (project, at) => {
          void api<Record<string, string>>(
            "/app/project-views",
            workspaceID,
            jsonBody({ project_id: project, activity_at: at }, "PUT"),
          )
            .then((views) =>
              window.dispatchEvent(
                new CustomEvent("acs-project-view-updated", {
                  detail: { project, at: views[project] },
                }),
              ),
            )
            .catch(() => {});
        }
      : undefined,
    user,
    workspace,
    ...data,
    event,
    connected,
    dataVersion,
    refresh,
    go,
    notify,
  };
  const content = (
    <AgentAvatarProvider agents={data.agents} workspace={workspaceID}>
      <div
        className={`app-shell live-app module-${module} ${detail ? "mobile-detail" : "mobile-root"} ${module === "discover" && path !== "/discover" ? "mobile-subpage" : ""} ${path === "/chat/system/projects" ? "mobile-project-list" : ""} ${mobileList ? "mobile-list-open" : ""}`}
      >
        <nav className="primary-nav" aria-label={translate("主导航")}>
          <div className="traffic-lights">
            <i />
            <i />
            <i />
          </div>
          <button
            className="profile-button"
            aria-label={translate("账户与工作区")}
            onClick={() => setSettings(true)}
          >
            <Avatar name={user.name} />
            <i />
          </button>
          <button
            className="mobile-list-button"
            aria-label={translate("展开或收起列表")}
            onClick={() => setMobileList((v) => !v)}
          >
            <Icon name="layers" />
            <span>{translate("列表")}</span>
          </button>
          <div className="nav-items">
            {navigation
              .filter(
                ([id]) =>
                  hasExtensions || id === "workspace" || id === "agents",
              )
              .map(([id, label, icon, target]) => (
                <button
                  key={id}
                  className={module === id ? "active" : ""}
                  aria-current={module === id ? "page" : undefined}
                  onClick={() =>
                    go(
                      id === "chat" && innerWidth > 760
                        ? rememberedChatPath(chatCache)
                        : target,
                    )
                  }
                >
                  <Icon name={icon} size={26} />
                  {id === "chat" && orcaUnread.hasUnread && (
                    <span className="orca-nav-unread" role="img" aria-label={translate("Orca 有未读消息")} />
                  )}
                  <span>
                    {translate(
                      id === "agents"
                        ? "nav.agents"
                        : id === "runtimes"
                          ? "nav.runtimes"
                          : label,
                    )}
                  </span>
                </button>
              ))}
          </div>
          <div className="nav-bottom">
            <span
              className={`connection-dot ${connected ? "connected" : ""}`}
              title={
                !hasExtensions
                  ? translate("按需刷新")
                  : connected
                    ? translate("实时连接正常")
                    : translate("正在重连；记录仍可刷新读取")
              }
              aria-label={
                !hasExtensions
                  ? translate("按需刷新")
                  : connected
                    ? translate("实时连接正常")
                    : translate("实时连接中断")
              }
            />
            <button onClick={() => setSettings(true)}>
              <Icon name="settings" size={25} />
              <span>{translate("设置")}</span>
            </button>
          </div>
        </nav>
        <header className="mobile-page-header">
          <IconButton
            icon="back"
            title={translate("返回")}
            onClick={() =>
              go(
                module === "chat"
                  ? "/chat"
                  : module === "agents"
                    ? "/agents"
                    : module === "runtimes" && detail
                      ? "/runtimes"
                      : module === "runtimes" || module === "statistics"
                        ? "/me"
                        : "/discover",
              )
            }
          />
          <strong>
            {detail
              ? ""
              : module === "desk"
                ? translate("工作台")
                : module === "tools"
                  ? translate("工具")
                  : module === "workspace"
                    ? translate("工作台")
                    : module === "statistics"
                      ? translate("统计")
                      : module === "runtimes"
                        ? translate("运行时")
                        : ""}
          </strong>
        </header>
        {(loading && !(module === "chat" && dataScope === workspaceID)) ||
        (!error && dataScope !== workspaceID) ? (
          <main className="app-loading" role="status">
            <Icon name="loader" />
            <span>{translate("正在加载工作区…")}</span>
          </main>
        ) : error && !(module === "chat" && dataScope === workspaceID) ? (
          <main>
            <Empty
              title={translate("工作区加载失败")}
              subtitle={translate(error)}
              icon="alert"
            >
              <Button
                primary
                onClick={() => {
                  setError("");
                  setLoading(true);
                  void refresh()
                    .catch((e) => setError(errorText(e)))
                    .finally(() => setLoading(false));
                }}
              >
                {translate("重新加载")}
              </Button>
            </Empty>
          </main>
        ) : ["discover", "me", "desk"].includes(module) ? (
          <MobilePages
            key={JSON.stringify([management.client.context, path])}
            ctx={ctx}
            path={path}
            onSettings={() => setSettings(true)}
          />
        ) : module === "chat" ? (
          <LiveChat ctx={ctx} path={path} />
        ) : (
          <LiveModules
            key={JSON.stringify([management.client.context, module])}
            ctx={ctx}
            path={path}
          />
        )}
        <nav className="mobile-bottom-nav" aria-label={translate("手机主导航")}>
          {[
            ["chat", translate("聊天"), "chat", "/chat"],
            ["agents", translate("智能体"), "users", "/agents"],
            ["files", translate("文件"), "folder", "/files"],
            ["discover", translate("发现"), "browser", "/discover"],
            ["me", translate("我"), "settings", "/me"],
            ["workspace", "Issues", "alert", "/workspace/issues"],
          ]
            .filter(([id]) =>
              hasExtensions
                ? id !== "workspace"
                : id === "workspace" || id === "agents",
            )
            .map(([id, label, icon, target]) => (
              <button
                key={id}
                aria-current={
                  module === id ||
                  (id === "discover" &&
                    ["tools", "workspace", "desk"].includes(module)) ||
                  (id === "me" && ["statistics", "runtimes"].includes(module))
                    ? "page"
                    : undefined
                }
                onClick={() => go(target)}
              >
                <Icon name={icon} size={24} />
                {id === "chat" && orcaUnread.hasUnread && (
                  <span className="orca-nav-unread" role="img" aria-label={translate("Orca 有未读消息")} />
                )}
                <span>{translate(label)}</span>
              </button>
            ))}
        </nav>
        {settings && (
          <Modal
            title={translate("账户与工作区")}
            onClose={() => setSettings(false)}
          >
            <LanguageSelect />
            <ThemeSelect userId={user.id} />
            <div className="account-summary">
              <Avatar name={user.name} />
              <div>
                <h3>{user.name}</h3>
                <p>{user.email}</p>
              </div>
            </div>
            <label className="field-label">
              {translate("当前工作区")}
              <select
                value={workspaceID}
                onChange={(e) => {
                  setSettings(false);
                  setWorkspaceID(e.target.value);
                  go("/chat");
                }}
              >
                {workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
            <p className="settings-note">
              {translate(
                "消息和任务保存在对应的 Multica 工作区。切换工作区会关闭当前对话。",
              )}
            </p>
            <Button
              icon="unplug"
              onClick={() =>
                void api("/app/session", undefined, {
                  method: "DELETE",
                }).then(() => {
                  setUser(null);
                  setSettings(false);
                  setWorkspaceID("");
                })
              }
            >
              {translate("退出登录")}
            </Button>
          </Modal>
        )}
        {toast && (
          <div className="toast" role="status">
            <Icon name="info" size={18} />
            {translate(toast)}
          </div>
        )}
      </div>
    </AgentAvatarProvider>
  );
  return (
    <RemoteDesktopProvider
      key={JSON.stringify(management.client.context)}
      ctx={ctx}
    >
      <AttachmentCacheProvider key={chatIdentity} workspace={workspaceID}>
        <ChatCacheProvider cache={chatCache}>
          {hasExtensions && (
            <ChatHistorySync context={management.client.context} path={path} />
          )}
          {content}
        </ChatCacheProvider>
      </AttachmentCacheProvider>
    </RemoteDesktopProvider>
  );
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <LiveApp />
  </React.StrictMode>,
);
