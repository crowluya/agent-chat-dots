import { t } from "./i18n";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Bell } from "lucide-react";
import type { AppContext } from "./live";
import { api, jsonBody } from "./api";
import { issueReferences } from "./chat-model";
import { Icon, Modal } from "./ui";
import { AgentAvatar } from "./agent-avatar";
import { IssueDialog } from "./management-issues";
import { IssueMarkdown, previewAttachment } from "./issue-markdown";
import { resultSummary } from "./result-summary";
import { AttachmentCard, FilePreview, previewKind } from "./attachment-preview";
import type { Comment } from "../contracts/management/index";
import { useChatSessionCache } from "./chat-cache-provider";
const labels = {
  success: "交付与完成",
  failure: "失败与阻塞",
  files: "显示交付附件",
  progress: "执行进度",
  desktop: "浏览器通知",
};
const initial = {
  success: true,
  failure: true,
  files: true,
  progress: false,
  desktop: false,
};
type Settings = typeof initial;
type Receipt = {
  id: number;
  room: string;
  issue: string;
  at: string;
  status: string;
  label: string;
  title?: string;
  kind: "success" | "failure" | "progress";
  agent?: string;
  comment?: string;
  files?: string;
  seen: number;
};
type Feed = {
  continuous?: boolean;
  events: Receipt[];
  settings: Record<string, Settings>;
  watches: { room: string; issue: string; label?: string }[];
};
const empty: Feed = { events: [], settings: {}, watches: [] };
const Context = createContext({
  feed: empty,
  send: async (_data?: unknown) => false,
});
const caption = (r: Receipt) =>
  (r.issue === "goal" ? t("Orca 目标") : r.label) + " · " + statusText(r);
const statusText = (r: Receipt) =>
  t(
    (
      {
        done: "已完成",
        completed: "已完成",
        complete: "已完成",
        in_review: "待审核",
        blocked: "已阻塞",
        failed: "执行失败",
        cancelled: "已取消",
        in_progress: "执行中",
        active: "执行中",
        paused: "已暂停",
        todo: "待办",
        usageLimited: "额度不足",
        budgetLimited: "预算不足",
      } as Record<string, string>
    )[r.status] || r.status,
  );
const isDirect = ({ room }: { room: string }) =>
  /^(?:direct|orca\/(?:direct|bot))\//.test(room);
export function ResultProvider({
  ctx,
  children,
  enabled,
}: {
  ctx: AppContext;
  children: ReactNode;
  enabled: boolean;
}) {
  const [feed, set] = useState(empty);
  const ticket = useRef(0),
    last = useRef(0);
  const workspace = ctx.workspace.id;
  const send = useCallback(
    async (data?: unknown) => {
      if (!enabled) return false;
      const seq = ++ticket.current;
      try {
        const next = await api<Feed>(
          "/app/results",
          workspace,
          data ? jsonBody(data) : { requestPriority: "background" },
        );
        if (seq > last.current) {
          last.current = seq;
          // Older gateways may still return group receipts during rollout.
          set({
            ...next,
            events: next.events.filter(isDirect),
            watches: next.watches.filter(isDirect),
          });
        }
        return true;
      } catch {
        return false;
      }
    },
    [workspace, enabled],
  );
  useEffect(() => {
    void send();
    const timer = setInterval(() => void send(), 30000);
    const online = () => void send();
    window.addEventListener("online", online);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", online);
    };
  }, [send]);
  useEffect(() => {
    if (!feed.watches.length) return;
    let timer: number | undefined;
    function update(event: Event) {
      const id = (event as CustomEvent).detail;
      if (id && !feed.watches.some((w) => w.issue === id)) return;
      if (timer === undefined)
        timer = window.setTimeout(() => {
          timer = undefined;
          void send();
        }, 1200);
    }
    window.addEventListener("result-change", update);
    return () => {
      window.removeEventListener("result-change", update);
      clearTimeout(timer);
    };
  }, [send, feed.watches]);
  const notified = useRef(new Set<number>());
  useEffect(() => {
    for (const r of feed.events) {
      if (r.seen || notified.current.has(r.id)) continue;
      notified.current.add(r.id);
      if (
        !feed.settings[r.room]?.desktop ||
        typeof Notification === "undefined" ||
        Notification.permission !== "granted"
      )
        continue;
      try {
        const note = new Notification(t("Agent Chat · 任务更新"), {
          body: caption(r),
          tag: workspace + "-" + r.id,
        });
        note.onclick = () => {
          window.focus();
          ctx.go("/chat/" + r.room);
          note.close();
        };
      } catch {
        /* Some mobile browsers only allow service-worker notifications. */
      }
    }
  }, [feed, ctx]);
  return (
    <Context.Provider value={{ feed, send }}>
      {enabled && <BackgroundSources />}
      {children}
    </Context.Provider>
  );
}
function BackgroundSources() {
  const cache = useChatSessionCache();
  const [rows, setRows] = useState<Source[]>([]);
  useEffect(
    () =>
      cache.onHistory((kind, key) => {
        if (kind !== "direct") return;
        const id = JSON.parse(key)[3];
        const room = kind + "/" + id;
        const agent = cache.sessions
          .get("list")
          ?.find((s) => s.id === id)?.agent_id;
        const messages = cache.direct.get(key)?.messages;
        const refs = messages
          ?.slice(-20)
          .filter(
            (m) =>
              m.role === "assistant" &&
              !("automation" in m && m.automation) &&
              /mention:\/\/issue\/|创建.{0,10}(?:事项|工单|issue)|created.{0,15}issue/i.test(
                m.content,
              ),
          )
          .map((m) => ({
            room,
            content: m.content,
            at: m.created_at,
            agent,
          }));
        if (refs?.length) setRows((old) => [...old, ...refs].slice(-40));
      }),
    [cache],
  );
  useResultSources(rows);
  return null;
}
type Source = { room: string; agent?: string; content: string; at?: string };
export function useResultSources(rows: Source[], goalRoom?: string) {
  const { send } = useContext(Context);
  const attempted = useRef(new Set<string>());
  useEffect(() => {
    function once(key: string, data: unknown) {
      if (attempted.current.has(key)) return;
      attempted.current.add(key);
      void send(data).then((ok) => {
        if (!ok) setTimeout(() => attempted.current.delete(key), 30000);
      });
    }
    if (goalRoom) once(goalRoom, { action: "goal", room: goalRoom });
    for (const { room, content, agent, at } of rows) {
      if (
        !at ||
        Date.now() - Date.parse(at) > 7 * 86400000 ||
        !content ||
        !/mention:\/\/issue\/|创建.{0,10}(?:事项|工单|issue)|created.{0,15}issue/i.test(
          content,
        )
      )
        continue;
      for (const ref of issueReferences(content))
        once(room + ref + at, {
          action: "bind",
          auto: true,
          room,
          ref,
          agent,
          at,
        });
    }
  }, [rows, send, goalRoom]);
}
export function useResultList() {
  const { feed } = useContext(Context);
  const unread = (room: string) =>
    feed.events.filter((r) => !r.seen && r.room === room);
  return {
    count: (room: string) => unread(room).length,
    latest: (room: string) => unread(room).at(-1),
    caption,
  };
}
export function ResultSettings({
  room,
  ctx,
}: {
  room: string;
  ctx: AppContext;
}) {
  const { feed, send } = useContext(Context);
  const [open, setOpen] = useState(false),
    [ref, setRef] = useState("");
  const settings = feed.settings[room] || initial;
  const [code, setCode] = useState(""),
    [verifying, setVerifying] = useState(false),
    [busy, setBusy] = useState(false);
  async function monitor() {
    setBusy(true);
    try {
      if (!feed.continuous && !verifying) {
        await api(
          "/app/login/send-code",
          undefined,
          jsonBody({ email: ctx.user.email }),
        );
        setVerifying(true);
        return;
      }
      await api(
        "/app/results/monitor",
        ctx.workspace.id,
        feed.continuous ? { method: "DELETE" } : jsonBody({ code }),
      );
      setCode("");
      setVerifying(false);
      await send();
    } catch {
      ctx.notify(t("后台授权更新失败，请检查登录状态或验证码。"));
    } finally {
      setBusy(false);
    }
  }
  const save = async (data: object) => {
    if (!(await send({ room, ...data })))
      ctx.notify(t("任务回传设置失败，请检查事项编号及访问权限"));
    else setRef("");
  };
  return (
    <>
      <button
        className="result-bell"
        aria-label={t("任务回传设置")}
        title={t("任务回传设置")}
        onClick={() => setOpen(true)}
      >
        <Bell size={17} />
      </button>
      {open && createPortal(
        <Modal title={t("任务回传设置")} onClose={() => setOpen(false)}>
          <div className="result-options">
            <p>{t("新建事项的交付结果会显示在当前会话，仅自己可见。")}</p>
            <section className="result-monitor">
              <p>
                {t(
                  "工作区后台监听独立于网页登录，退出网页后仍会读取任务结果。可随时停止。",
                )}
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void monitor();
                }}
              >
                {verifying && !feed.continuous && (
                  <input
                    required
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    placeholder={t("邮箱验证码")}
                    value={code}
                    onChange={(e) => setCode(e.target.value.trim())}
                  />
                )}
                <button type="submit" className="button" disabled={busy}>
                  {feed.continuous
                    ? t("停止工作区后台监听")
                    : verifying
                      ? t("确认开启")
                      : t("开启工作区后台监听")}
                </button>
              </form>
            </section>
            {(Object.keys(labels) as (keyof Settings)[]).map((k) => (
              <label key={k}>
                {t(labels[k])}
                <input
                  type="checkbox"
                  checked={settings[k]}
                  onChange={async (e) => {
                    const checked = e.target.checked;
                    if (
                      k === "desktop" &&
                      checked &&
                      (typeof Notification === "undefined" ||
                        (await Notification.requestPermission().catch(
                          () => "denied",
                        )) !== "granted")
                    )
                      return ctx.notify(t("请在支持通知的浏览器中允许通知"));
                    void save({
                      action: "settings",
                      settings: { [k]: checked },
                    });
                  }}
                />
              </label>
            ))}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save({ action: "bind", ref: ref.trim().toUpperCase() });
              }}
            >
              <input
                placeholder={t("事项编号，如 ABC-123")}
                value={ref}
                onChange={(e) => setRef(e.target.value)}
              />
              <button className="button" disabled={!ref.trim()}>
                {t("绑定事项")}
              </button>
            </form>
            {feed.watches
              .filter((w) => w.room === room)
              .map((w) => (
                <label key={w.issue}>
                  {w.label ||
                    feed.events.find((r) => r.issue === w.issue)?.label ||
                    (w.issue === "goal" ? t("Orca 目标") : w.issue.slice(0, 8))}
                  <button
                    className="button"
                    onClick={() =>
                      void save({ action: "unbind", ref: w.issue })
                    }
                  >
                    {t("停止跟踪")}
                  </button>
                </label>
              ))}
          </div>
        </Modal>,
        document.body,
      )}
    </>
  );
}
function Deliverables({
  comment,
  ctx,
  onOpen,
}: {
  comment: Comment;
  ctx: AppContext;
  onOpen: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  const unique = new Map(comment.attachments?.map((item) => [item.id, item]));
  if (!unique.size) return null;
  const attachments = Array.from(unique.values(), previewAttachment);
  const images = attachments.filter((f) => previewKind(f) === "image");
  const documents = attachments.filter((f) => previewKind(f) !== "image");
  const limit = 3;
  const moreImages = images.length - limit;
  const moreFiles = documents.length - limit;
  const visible = all ? undefined : limit;
  return (
    <div className="receipt-files">
      {images.length > 0 && (
        <div className="receipt-images">
          {images.slice(0, visible).map((file) => (
            <AttachmentCard
              key={file.id}
              file={file}
              ctx={ctx}
              inline
              onOpen={() => onOpen(file.id)}
            />
          ))}
          {!all && moreImages > 0 && (
            <button
              type="button"
              aria-label={t("查看全部图片")}
              onClick={() => setAll(true)}
            >
              +{moreImages}
            </button>
          )}
        </div>
      )}
      {documents.slice(0, visible).map((file) => (
        <AttachmentCard
          key={file.id}
          file={file}
          ctx={ctx}
          showFileType
          onOpen={() => onOpen(file.id)}
        />
      ))}
      {(moreFiles > 0 || (all && moreImages > 0)) && (
        <button
          type="button"
          className="receipt-more"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? t("收起附件") : t("还有 {0} 个文件", [moreFiles])}
        </button>
      )}
    </div>
  );
}
function Card({
  ctx,
  r,
  files,
  read,
}: {
  ctx: AppContext;
  r: Receipt;
  files: boolean;
  read: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [comment, setComment] = useState<Comment>(),
    [file, setFile] = useState(""),
    [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = ref.current!;
    const observer = new IntersectionObserver(([entry]) =>
      setVisible(entry.isIntersecting),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible || r.seen) return;
    const mark = () => {
      if (!document.hidden) read();
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [visible, r.seen, read]);
  const client = ctx.management.client;
  useEffect(() => {
    if (!visible || !r.comment || comment || failed) return;
    const abort = new AbortController();
    void (async () => {
      let cursor: string | undefined;
      do {
        const page = await client.comments(r.issue, cursor, abort.signal);
        if (abort.signal.aborted) return;
        const match = page.items.find((c) => c.id === r.comment);
        if (match) {
          setComment(match);
          return;
        }
        cursor = page.nextCursor || undefined;
      } while (cursor && !abort.signal.aborted);
      if (!abort.signal.aborted) setFailed(true);
    })().catch(() => {
      if (!abort.signal.aborted) setFailed(true);
    });
    return () => abort.abort();
  }, [visible, r.issue, r.comment, client, comment, failed]);
  const summary = useMemo(
    () => resultSummary(comment?.content || "", r.title),
    [comment, r.title],
  );
  const selected = comment?.attachments?.find((f) => f.id === file);
  return (
    <div
      ref={ref}
      className="message assistant result-message"
      data-result={r.id}
    >
      <AgentAvatar agentID={r.agent} size="small" />
      <div className="message-body">
        <div className="message-author">
          {ctx.agents.find((a) => a.id === r.agent)?.name ||
            comment?.author.name ||
            t("任务回传")}{" "}
          <time>{new Date(r.at).toLocaleString()}</time>
        </div>
        {r.issue === "goal" ? (
          <div className="bubble">
            <strong>{caption(r)}</strong>
          </div>
        ) : (
          <div className="bubble receipt-card">
            <div className="receipt-header">
              <span
                className="receipt-status"
                data-kind={r.status === "in_review" ? "review" : r.kind}
              >
                {statusText(r)}
              </span>
              <span>{r.label}</span>
            </div>
            {r.title && <strong className="receipt-title">{r.title}</strong>}
            {failed ? (
              <div className="receipt-retry">
                {t("回传内容加载失败")}
                <button type="button" onClick={() => setFailed(false)}>
                  {t("重试")}
                </button>
              </div>
            ) : r.comment && !comment ? (
              <span role="status" className="receipt-summary">
                {t("正在加载…")}
              </span>
            ) : !expanded && summary ? (
              <p className="receipt-summary">{summary}</p>
            ) : null}
            {files && comment && (
              <Deliverables comment={comment} ctx={ctx} onOpen={setFile} />
            )}
            {expanded && comment && (
              <IssueMarkdown
                text={comment.content}
                attachments={files ? comment.attachments || [] : []}
                separateAttachments
                ctx={ctx}
                onOpen={setFile}
              />
            )}
            <div className="receipt-actions">
              {comment?.content.trim() && (
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpanded(!expanded)}
                >
                  <Icon name="down" size={15} />
                  {expanded ? t("收起详情") : t("展开详情")}
                </button>
              )}
              <button type="button" onClick={() => setOpen(true)}>
                {t("查看事项")}
                <Icon name="right" size={15} />
              </button>
            </div>
          </div>
        )}
      </div>
      {open && (
        <IssueDialog id={r.issue} ctx={ctx} onClose={() => setOpen(false)} />
      )}
      {files && selected && (
        <FilePreview
          file={previewAttachment(selected)}
          ctx={ctx}
          onClose={() => setFile("")}
        />
      )}
    </div>
  );
}
export function useResultTimeline(ctx: AppContext, room: string) {
  const { feed, send } = useContext(Context);
  const seen = useRef(new Set<string>());
  const rows = feed.events.filter((r) => r.room === room);
  return function timeline<T>(
    messages: T[],
    time: (m: T) => string | undefined,
    render: (m: T, index: number) => ReactNode,
  ) {
    if (!rows.length) return messages.map(render);
    const nodes: ReactNode[] = [];
    let index = 0;
    function before(at: number) {
      while (index < rows.length && Date.parse(rows[index].at) <= at) {
        const r = rows[index++];
        nodes.push(
          <Card
            key={["result", r.id, r.comment, r.files].join("-")}
            r={r}
            ctx={ctx}
            files={feed.settings[room]?.files ?? true}
            read={() => {
              const key = [r.id, r.comment, r.files].join("-");
              if (seen.current.has(key)) return;
              seen.current.add(key);
              void send({ action: "read", room, id: r.id }).then((ok) => {
                if (!ok) seen.current.delete(key);
              });
            }}
          />,
        );
      }
    }
    messages.forEach((m, i) => {
      before(Date.parse(time(m) || ""));
      nodes.push(render(m, i));
    });
    before(Infinity);
    return nodes;
  };
}
