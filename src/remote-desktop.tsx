import { boundStorageKey } from "./bound-storage";
import { t as translate } from "./i18n.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type DesktopClient from "./vnc-client";
import type { DesktopState, DisplayScale } from "./vnc-client";
import {
  api,
  errorText,
  jsonBody,
  type Agent,
  type ChatSession,
  type Group,
  type Runtime,
} from "./api";
import type { AppContext } from "./live";
import { Button, Icon, IconButton } from "./ui";

type Phase = "idle" | "connecting" | "credentials" | "connected" | "error";
const qualityPresets = {
  smooth: { quality: 2, compression: 6 },
  balanced: { quality: 6, compression: 2 },
  sharp: { quality: 9, compression: 2 },
};
type Quality = keyof typeof qualityPresets;
const secureAuthError =
  "macOS 用户名密码认证需要 HTTPS。请在浏览器顶部地址栏打开 HTTPS 版聊天页面，重新登录后连接；运行时 IP 只填写 IP，不加 https://。";
export function RemoteDesktop({
  ctx,
  session,
  group,
  members,
  onAgentChange,
  agent,
  runtime,
  active = true,
  onClose,
}: {
  ctx: AppContext;
  session?: ChatSession;
  group?: Group;
  members?: Agent[];
  onAgentChange?: (id: string) => void;
  agent: Agent;
  runtime?: Runtime;
  active?: boolean;
  onClose: () => void;
}) {
  const storageKey = boundStorageKey(
    localStorage,
    ctx.management.client.context,
    "vnc",
    `acs-vnc:${ctx.user.id}:${ctx.workspace.id}:${agent.runtime_id}`,
    agent.runtime_id,
  );
  const [target] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "{}");
      return saved && typeof saved === "object" && !Array.isArray(saved)
        ? saved
        : {};
    } catch {
      return {};
    }
  });
  const [host, setHost] = useState<string>(
    typeof target.host === "string" ? target.host : "",
  );
  const [port, setPort] = useState(String(target.port || 5900));
  const [ipVisible, setIPVisible] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [httpsUrl, setHttpsUrl] = useState("");
  const [control, setControl] = useState(false);
  const [desktopName, setDesktopName] = useState("");
  const [needsUsername, setNeedsUsername] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [displayScale, setDisplayScale] = useState<DisplayScale>(
    ["fit", "1", "0.75", "0.5"].includes(target.displayScale)
      ? target.displayScale
      : "fit",
  );
  const [quality, setQuality] = useState<Quality>(
    ["smooth", "balanced", "sharp"].includes(target.quality)
      ? target.quality
      : "balanced",
  );
  const [desktop, setDesktop] = useState<DesktopState>({
    width: 0,
    height: 0,
    canResize: false,
  });
  const [resolution, setResolution] = useState("1280x720");
  const [resizePending, setResizePending] = useState(false);
  const [resizeNotice, setResizeNotice] = useState("");
  const resizeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const [latency, setLatency] = useState<number | "measuring" | "stale">(
    "measuring",
  );
  const transport = useRef<WebSocket | null>(null);
  const latencyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const root = useRef<HTMLElement>(null),
    screen = useRef<HTMLDivElement>(null);
  const rfb = useRef<DesktopClient | null>(null),
    attempt = useRef(0),
    pending = useRef<AbortController | null>(null);
  const connectTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const closeConnection = () => {
    attempt.current++;
    pending.current?.abort();
    pending.current = null;
    clearTimeout(connectTimer.current);
    clearTimeout(latencyTimer.current);
    clearTimeout(resizeTimer.current);
    latencyTimer.current = undefined;
    const active = rfb.current;
    rfb.current = null;
    active?.disconnect();
    transport.current?.close();
    transport.current = null;
  };
  useEffect(() => () => closeConnection(), []);
  const busy = ["connecting", "credentials", "connected"].includes(phase);
  const connected = phase === "connected";
  useLayoutEffect(() => {
    if (!active) {
      setIPVisible(false);
      if (document.fullscreenElement === root.current)
        void document.exitFullscreen().catch(() => {});
    }
    if (rfb.current) {
      rfb.current.setInteractionEnabled(active && control);
    }
  }, [active, control, connected]);
  useEffect(() => {
    if (!connected) return;
    const client = rfb.current;
    if (client) {
      client.setDisplayScale(displayScale);
      client.qualityLevel = qualityPresets[quality].quality;
      client.compressionLevel = qualityPresets[quality].compression;
    }
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          host: host.trim(),
          port: Number(port),
          displayScale,
          quality,
        }),
      );
    } catch {}
  }, [connected, displayScale, quality, storageKey, host, port]);
  const hasWebCrypto = !!globalThis.crypto?.subtle;
  useEffect(() => {
    if (hasWebCrypto) return;
    let active = true;
    void api<{ httpsOrigin?: string }>("/app/config")
      .then((config) => {
        if (!active || !config.httpsOrigin) return;
        const destination = new URL(config.httpsOrigin);
        if (
          destination.protocol !== "https:" ||
          destination.username ||
          destination.password
        )
          return;
        destination.pathname = location.pathname;
        destination.search = location.search;
        destination.hash = location.hash;
        setHttpsUrl(destination.href);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [hasWebCrypto]);
  const status = {
    idle: translate("未连接"),
    connecting: translate("正在连接"),
    credentials: translate("需要登录凭据"),
    connected: control ? translate("键鼠控制中") : translate("只读查看"),
    error: translate("连接失败"),
  }[phase];
  async function connect() {
    if (busy) return;
    if (username && !hasWebCrypto) {
      setPhase("error");
      setError(translate(secureAuthError));
      return;
    }
    closeConnection();
    const id = attempt.current;
    const controller = new AbortController();
    pending.current = controller;
    setPhase("connecting");
    setError("");
    setControl(false);
    setDesktopName("");
    setLatency("measuring");
    setDesktop({ width: 0, height: 0, canResize: false });
    setResizePending(false);
    setResizeNotice("");
    setIPVisible(false);
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const [grant, { default: Client }] = await Promise.all([
        api<{ path: string }>("/app/vnc/sessions", ctx.workspace.id, {
          ...jsonBody({
            host: host.trim(),
            port: Number(port),
            ...(group
              ? { group_id: group.id, agent_id: agent.id }
              : { chat_session_id: session?.id }),
          }),
          signal: controller.signal,
        }),
        import("./vnc-client"),
      ]);
      if (attempt.current !== id || !screen.current) return;
      const url = new URL(grant.path, location.origin);
      url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
      const socket = new WebSocket(url.href, "acs-vnc-latency");
      transport.current = socket;
      // Register before noVNC attaches its message handler. Text telemetry must
      // never enter the binary RFB decoder; screen bytes pass through untouched.
      socket.addEventListener("message", (event) => {
        if (typeof event.data !== "string") return;
        event.stopImmediatePropagation();
        if (attempt.current !== id || transport.current !== socket) return;
        try {
          const sample = JSON.parse(event.data);
          if (
            sample.type !== "vnc-latency" ||
            typeof sample.rttMs !== "number" ||
            !Number.isFinite(sample.rttMs) ||
            sample.rttMs < 0
          )
            return;
          setLatency(Math.round(sample.rttMs));
          clearTimeout(latencyTimer.current);
          latencyTimer.current = setTimeout(() => setLatency("stale"), 10000);
        } catch {}
      });
      const client = new Client(screen.current, socket, {
        credentials: {
          ...(username ? { username } : {}),
          ...(password ? { password } : {}),
        },
      });
      rfb.current = client;
      client.setDisplayScale(displayScale);
      client.qualityLevel = qualityPresets[quality].quality;
      client.compressionLevel = qualityPresets[quality].compression;
      client.resizeSession = false;
      client.viewOnly = true;
      client.background = "#111827";
      let failure = "";
      const current = () => attempt.current === id && rfb.current === client;
      const waiting = () => {
        clearTimeout(connectTimer.current);
      };
      connectTimer.current = setTimeout(() => {
        if (!current()) return;
        closeConnection();
        setPhase("error");
        setError(translate("连接超时，请检查运行时的 VNC 服务、IP 和端口。"));
      }, 20000);
      client.addEventListener("connect", () => {
        if (!current()) return;
        waiting();
        setPhase("connected");
        setIPVisible(false);
        setDesktop(client.desktopState);
        if (!latencyTimer.current)
          latencyTimer.current = setTimeout(() => setLatency("stale"), 10000);
        setPassword("");
        const canvas = screen.current?.querySelector("canvas");
        if (canvas) {
          canvas.setAttribute("aria-label", translate("远程桌面画面"));
          canvas.tabIndex = 0;
        }
      });
      client.addEventListener("desktopstate", () => {
        if (current()) setDesktop(client.desktopState);
      });
      client.addEventListener("resolutionresult", (event) => {
        if (!current()) return;
        clearTimeout(resizeTimer.current);
        setResizePending(false);
        const result = (
          event as CustomEvent<DesktopState & { accepted: boolean }>
        ).detail;
        setResizeNotice(
          result.accepted
            ? translate("远端已确认，实际接收 {0}×{1}。", [
                result.width,
                result.height,
              ])
            : translate("远端拒绝调整，实际接收仍为 {0}×{1}。", [
                result.width,
                result.height,
              ]),
        );
      });
      client.addEventListener("credentialsrequired", (event) => {
        if (!current()) return;
        waiting();
        const requiresUsername = (
          event as CustomEvent<{ types: string[] }>
        ).detail.types.includes("username");
        if (requiresUsername && !hasWebCrypto) {
          closeConnection();
          setPhase("error");
          setError(translate(secureAuthError));
          return;
        }
        setNeedsUsername(requiresUsername);
        setPhase("credentials");
      });
      client.addEventListener("desktopname", (event) => {
        if (current())
          setDesktopName((event as CustomEvent<{ name: string }>).detail.name);
      });
      client.addEventListener("securityfailure", (event) => {
        if (!current()) return;
        failure = translate("VNC 认证失败{0}", [
          (event as CustomEvent<{ reason?: string }>).detail.reason
            ? `：${(event as CustomEvent<{ reason: string }>).detail.reason}`
            : translate("，请检查用户名或密码"),
        ]);
        setError(failure);
      });
      client.addEventListener("disconnect", (event) => {
        if (!current()) return;
        waiting();
        clearTimeout(latencyTimer.current);
        clearTimeout(resizeTimer.current);
        setResizePending(false);
        latencyTimer.current = undefined;
        rfb.current = null;
        transport.current = null;
        const clean = (event as CustomEvent<{ clean: boolean }>).detail.clean;
        setPhase(clean && !failure ? "idle" : "error");
        setControl(false);
        setIPVisible(false);
        setError(
          failure ||
            (clean
              ? translate("连接已断开。")
              : translate(
                  "未能连接或连接已中断，请检查运行时的 VNC 服务、IP、端口和访问权限。",
                )),
        );
      });
    } catch (e) {
      if (attempt.current === id) {
        const message = controller.signal.aborted
          ? translate("连接请求超时，请重试。")
          : errorText(e);
        closeConnection();
        setPhase("error");
        setError(message);
      }
    } finally {
      clearTimeout(timeout);
      if (pending.current === controller) pending.current = null;
    }
  }
  return (
    <aside
      className={`remote-desktop-panel ${connected ? "is-connected" : ""}`}
      ref={root}
      inert={!active}
      aria-hidden={!active || undefined}
      aria-label={translate("{0}的远程桌面", [agent.name])}
    >
      <header className="remote-desktop-header">
        <Icon name="runtime" />
        <div>
          <h2>
            {agent.name} {translate("的电脑")}
          </h2>
          <p title={runtime?.custom_name || runtime?.name || agent.runtime_id}>
            {runtime?.custom_name || runtime?.name || translate("关联运行时")}
            {desktopName ? ` · ${desktopName}` : ""}
          </p>
        </div>
        <IconButton
          icon="expand"
          title={translate("全屏远程桌面")}
          onClick={() => {
            if (!root.current?.requestFullscreen || !document.exitFullscreen) {
              setError(translate("当前浏览器不支持全屏，可继续在面板内操作。"));
              return;
            }
            const action =
              document.fullscreenElement === root.current
                ? document.exitFullscreen()
                : root.current?.requestFullscreen();
            void action?.catch(() =>
              setError(translate("当前浏览器无法进入全屏。")),
            );
          }}
        />
        <IconButton
          icon="x"
          title={translate("关闭远程桌面")}
          onClick={onClose}
        />
      </header>
      {group && members && onAgentChange && (
        <div className="remote-desktop-member">
          <label>
            {translate("群成员电脑")}
            <select
              aria-label={translate("群成员电脑")}
              value={agent.id}
              onChange={(event) => onAgentChange(event.target.value)}
            >
              {members.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                  {member.id === group.captain_id ? translate(" · 队长") : ""}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <div className="remote-desktop-toolbar">
        <span className={`remote-desktop-status ${phase}`} role="status">
          <i />
          {status}
        </span>
        {connected && (
          <>
            <div className="remote-desktop-address-wrap">
              <span
                className="remote-desktop-address"
                aria-label={translate("VNC 地址")}
                title={ipVisible ? `${host}:${port}` : undefined}
              >
                {ipVisible ? host : "*****"}:{port}
              </span>
              <button
                className="icon-button remote-ip-toggle"
                aria-label={
                  ipVisible
                    ? translate("隐藏 IP 地址")
                    : translate("显示 IP 地址")
                }
                title={
                  ipVisible
                    ? translate("隐藏 IP 地址")
                    : translate("显示 IP 地址")
                }
                aria-pressed={ipVisible}
                onClick={() => setIPVisible(!ipVisible)}
              >
                <Icon name={ipVisible ? "eye-off" : "eye"} size={16} />
              </button>
            </div>
            <button
              className="remote-control-toggle"
              aria-pressed={control}
              onClick={() => {
                const next = !control;
                setControl(next);
                if (rfb.current) {
                  rfb.current.setInteractionEnabled(active && next);
                  if (active && next) rfb.current.focus();
                }
              }}
            >
              <Icon name={control ? "lock" : "cursor"} size={14} />
              {control ? translate("切回只读") : translate("允许键鼠控制")}
            </button>
            <IconButton
              icon="keyboard"
              title={translate("发送 Ctrl+Alt+Del")}
              disabled={!control}
              onClick={() => rfb.current?.sendCtrlAltDel()}
            />
            <button
              className="remote-settings-toggle"
              aria-expanded={settingsOpen}
              onClick={() => setSettingsOpen(!settingsOpen)}
            >
              {translate("画面设置")}
            </button>
          </>
        )}
        {busy && (
          <Button
            icon="unplug"
            onClick={() => {
              closeConnection();
              setPhase("idle");
              setError("");
              setControl(false);
              setIPVisible(false);
              setPassword("");
            }}
          >
            {translate("断开")}
          </Button>
        )}
      </div>
      {connected && settingsOpen && (
        <section
          className="remote-desktop-options"
          aria-label={translate("VNC 画面设置")}
        >
          <div className="remote-desktop-option-grid">
            <label>
              {translate("远端发送分辨率")}
              <select
                aria-label={translate("远端发送分辨率")}
                value={resolution}
                disabled={!desktop.canResize || !control || resizePending}
                onChange={(e) => setResolution(e.target.value)}
              >
                <option value="800x600">800 × 600</option>
                <option value="960x540">960 × 540</option>
                <option value="1280x720">
                  {translate("1280 × 720 · 省流")}
                </option>
                <option value="1600x900">1600 × 900</option>
                <option value="1920x1080">1920 × 1080</option>
              </select>
            </label>
            <Button
              disabled={!desktop.canResize || !control || resizePending}
              onClick={() => {
                const client = rfb.current;
                if (!client) return;
                try {
                  const [width, height] = resolution.split("x").map(Number);
                  if (!client.requestResolution(width, height)) {
                    setResizeNotice(
                      translate("当前已是 {0}×{1}。", [width, height]),
                    );
                    return;
                  }
                  setResizePending(true);
                  setResizeNotice(translate("请求已发送，正在等待远端确认…"));
                  const id = attempt.current;
                  clearTimeout(resizeTimer.current);
                  resizeTimer.current = setTimeout(() => {
                    if (attempt.current === id && rfb.current === client)
                      setResizeNotice(
                        translate(
                          "远端尚未确认，请等待响应或重新连接；实际接收尺寸以下方数值为准。",
                        ),
                      );
                  }, 30000);
                } catch (e) {
                  setResizeNotice(errorText(e));
                }
              }}
            >
              {resizePending ? translate("等待确认…") : translate("应用分辨率")}
            </Button>
            <label>
              {translate("网页接收显示比例")}
              <select
                aria-label={translate("网页接收显示比例")}
                value={displayScale}
                onChange={(e) =>
                  setDisplayScale(e.target.value as DisplayScale)
                }
              >
                <option value="fit">{translate("适应窗口")}</option>
                <option value="1">{translate("100% · 原始大小")}</option>
                <option value="0.75">75%</option>
                <option value="0.5">50%</option>
              </select>
            </label>
            <label>
              {translate("传输画质")}
              <select
                aria-label={translate("VNC 传输画质")}
                value={quality}
                onChange={(e) => setQuality(e.target.value as Quality)}
              >
                <option value="smooth">
                  {translate("流畅 · 低画质 / 高压缩")}
                </option>
                <option value="balanced">{translate("均衡")}</option>
                <option value="sharp">{translate("清晰 · 高画质")}</option>
              </select>
            </label>
          </div>
          <p
            className="remote-desktop-actual"
            aria-label={translate("实际接收分辨率")}
          >
            {translate("实际接收：")}
            {desktop.width} × {desktop.height}
          </p>
          <p className="remote-desktop-option-note">
            {!desktop.canResize
              ? translate(
                  "远端服务尚未声明支持分辨率调整；macOS 屏幕共享可能需要在远端系统设置中修改。",
                )
              : !control
                ? translate("允许键鼠控制后可调整远端分辨率。")
                : translate(
                    "应用分辨率会改变远端桌面尺寸，也可能影响其他查看者。",
                  )}
            {translate(
              "网页显示比例只改变显示大小，不减少传输像素。画质和压缩效果取决于远端编码支持。",
            )}
          </p>
          {resizeNotice && (
            <p className="remote-desktop-option-notice" role="status">
              {resizeNotice}
            </p>
          )}
        </section>
      )}
      {!connected && (
        <form
          className="remote-desktop-form"
          onSubmit={(event) => {
            event.preventDefault();
            void connect();
          }}
        >
          <div className="remote-desktop-fields">
            <label>
              {translate("运行时 IP")}
              <div className="remote-desktop-host-input">
                <input
                  aria-label={translate("VNC IP 地址")}
                  placeholder={
                    ipVisible ? translate("例如 100.64.0.10") : "*****"
                  }
                  autoComplete="off"
                  value={ipVisible ? host : host ? "*****" : ""}
                  readOnly={!ipVisible}
                  onChange={(e) => setHost(e.target.value)}
                  disabled={busy}
                  required
                />
                <button
                  type="button"
                  className="icon-button remote-ip-toggle"
                  aria-label={
                    ipVisible
                      ? translate("隐藏 IP 地址")
                      : translate("显示 IP 地址")
                  }
                  title={
                    ipVisible
                      ? translate("隐藏 IP 地址")
                      : translate("显示 IP 地址")
                  }
                  aria-pressed={ipVisible}
                  onClick={() => setIPVisible(!ipVisible)}
                >
                  <Icon name={ipVisible ? "eye-off" : "eye"} size={16} />
                </button>
              </div>
            </label>
            <label className="remote-desktop-port">
              {translate("端口")}
              <input
                aria-label={translate("VNC 端口")}
                type="number"
                min="1"
                max="65535"
                inputMode="numeric"
                value={port}
                onChange={(e) => setPort(e.target.value)}
                disabled={busy}
                required
              />
            </label>
          </div>
          {!hasWebCrypto && (
            <p className="remote-desktop-hint" role="note">
              {translate(
                "当前打开的是 HTTP 网页。连接 macOS 前，请在浏览器顶部地址栏打开 HTTPS 版聊天页面。",
              )}
              {httpsUrl && (
                <>
                  {" "}
                  <a href={httpsUrl}>{translate("切换到 HTTPS 网页")}</a>。
                </>
              )}
              {translate("运行时 IP 只填 IP，不加 https://。")}
            </p>
          )}
          {phase !== "credentials" && (
            <details className="remote-desktop-credentials">
              <summary>{translate("连接凭据（可选）")}</summary>
              <label>
                {translate("用户名")}
                <input
                  aria-label={translate("VNC 用户名")}
                  autoComplete="off"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  disabled={busy}
                />
              </label>
              <label>
                {translate("密码")}
                <input
                  aria-label={translate("VNC 密码")}
                  type="password"
                  autoComplete="off"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={busy}
                />
              </label>
              <small>{translate("密码仅用于本次连接。")}</small>
            </details>
          )}
          {phase !== "credentials" && (
            <Button
              primary
              icon={busy ? "refresh" : "plug"}
              disabled={busy || !host.trim() || !port || !agent.runtime_id}
              type="submit"
            >
              {busy ? translate("正在连接…") : translate("连接电脑")}
            </Button>
          )}
          {!agent.runtime_id && (
            <p className="remote-desktop-hint">
              {translate("此智能体尚未绑定运行时。")}
            </p>
          )}
        </form>
      )}
      {phase === "credentials" && (
        <form
          className="remote-desktop-auth"
          onSubmit={(e) => {
            e.preventDefault();
            rfb.current?.sendCredentials({ username, password });
            setPhase("connecting");
            const client = rfb.current;
            clearTimeout(connectTimer.current);
            connectTimer.current = setTimeout(() => {
              if (client && rfb.current === client) {
                closeConnection();
                setPhase("error");
                setError(translate("认证响应超时，请检查 VNC 服务后重试。"));
              }
            }, 20000);
          }}
        >
          <p>
            {translate("VNC 服务需要")}
            {needsUsername ? translate("用户名和") : ""}
            {translate("密码")}
          </p>
          {needsUsername && (
            <label>
              {translate("用户名")}
              <input
                aria-label={translate("认证用户名")}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="off"
                required
              />
            </label>
          )}
          <label>
            {translate("密码")}
            <input
              aria-label={translate("认证密码")}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="off"
              autoFocus
              required
            />
          </label>
          <Button type="submit" primary>
            {translate("继续连接")}
          </Button>
        </form>
      )}
      {error && (
        <p className="remote-desktop-error" role="alert">
          <Icon name="alert" size={16} />
          {translate(error)}
        </p>
      )}
      <div className="remote-desktop-stage">
        <div
          ref={screen}
          className="remote-desktop-screen"
          aria-label={translate("VNC 画面区域")}
        />
        {connected && (
          <span
            className="remote-desktop-latency"
            aria-label={translate("VNC 网络延迟")}
            data-state={typeof latency === "number" ? "ready" : latency}
            title={translate(
              "浏览器与 VNC 网关的网络往返时间（RTT），含发送排队；不含网关到远程电脑及画面编码、渲染耗时。每 3 秒测量。",
            )}
          >
            {translate("延迟")}{" "}
            {typeof latency === "number"
              ? `${latency} ms`
              : latency === "stale"
                ? translate("等待响应…")
                : translate("测量中…")}
          </span>
        )}
        {!connected && (
          <div className="remote-desktop-empty">
            <span>
              <Icon name="runtime" size={36} />
            </span>
            <h3>
              {phase === "connecting"
                ? translate("正在建立连接")
                : phase === "credentials"
                  ? translate("等待认证")
                  : translate("连接到运行时电脑")}
            </h3>
            <p>
              {translate("输入已开启 VNC 的运行时 IP 和端口，")}
              <br />
              {translate("在聊天旁查看和操作电脑。")}
            </p>
          </div>
        )}
      </div>
      <footer className="remote-desktop-footer">
        <Icon name="shield" size={14} />
        <span>
          {connected
            ? (displayScale === "fit"
                ? translate("画面适应窗口 · ")
                : translate("显示 {0}% · ", [Number(displayScale) * 100])) +
              (control
                ? translate("点击画面后可使用键鼠")
                : translate("当前只读，可切换键鼠控制"))
            : translate("连接由 Agent Chat Dots 服务转接")}
        </span>
      </footer>
    </aside>
  );
}
