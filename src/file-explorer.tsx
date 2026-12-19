import type { Context } from "../contracts/management/index";
import { usePreviewReading, useReadingScroll } from "./use-preview-reading";
import { boundStorageKey } from "./bound-storage";
import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, jsonBody, errorText } from "./api";
import type { AppContext } from "./live";
import { Icon, IconButton } from "./ui";
import { t } from "./i18n";
import { ResizeHandle } from "./chat-layout";
import { useFilePanelLayout } from "./file-panel-layout";
import {
  markdownFilePath,
  type DirectoryPage,
  type FileEntry,
  type FilePreview,
} from "./file-browser-model";

type Scope = { computer_id: string };
type Binding = {
  configured: boolean;
  machine: string;
  runtime_id: string;
  binding_version: string;
  roots: { id: string; label: string }[];
};
const sizeLabel = (size: number) =>
  size < 1024
    ? `${size} B`
    : size < 1024 * 1024
      ? `${(size / 1024).toFixed(1)} KiB`
      : `${(size / 1024 / 1024).toFixed(1)} MiB`;

async function queryFiles<T>(workspace: string, init: RequestInit): Promise<T> {
  try {
    return await api<T>("/app/runtime-files/query", workspace, init);
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "status" in error &&
      error.status === 0
    )
      throw Error(t("文件读取失败，请检查连接后重试。"));
    throw error;
  }
}

export function FileExplorer({
  ctx,
  runtimeID,
  standalone = false,
  navigationRoot = "/runtimes",
  onClose,
}: {
  ctx: AppContext;
  runtimeID?: string;
  standalone?: boolean;
  navigationRoot?: string;
  onClose: () => void;
}) {
  const computers = ctx.runtimes
    .filter((r) => r.daemon_id && r.runtime_mode !== "cloud")
    .sort(
      (a, b) =>
        Number(b.owner_id === ctx.user.id) - Number(a.owner_id === ctx.user.id),
    );
  const [selected, setSelected] = useState(runtimeID || computers[0]?.id || "");
  const computer = computers.some((r) => r.id === selected)
    ? selected
    : runtimeID
      ? ""
      : computers[0]?.id || "";
  const scope: Scope = { computer_id: computer };
  const layout = useFilePanelLayout(
    boundStorageKey(
      localStorage,
      ctx.management.client.context,
      "files-layout",
      `files-layout:${ctx.user.id}:${ctx.workspace.id}`,
    ),
  );
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [onClose]);
  return (
    <>
      {!standalone && (
        <ResizeHandle
          className="files-panel-resizer"
          label={t("文件面板宽度")}
          value={layout.width}
          min={420}
          max={layout.panelMax}
          reset={layout.defaults.panel}
          reverse
          onChange={(value) => layout.change("panel", value)}
        />
      )}
      <aside
        ref={layout.panel}
        className={`runtime-files-panel ${standalone ? "standalone" : ""}`}
        aria-label={t("运行时文件")}
        style={
          {
            "--files-width": `${layout.width}px`,
            "--files-tree-width": `${layout.tree}px`,
          } as import("react").CSSProperties
        }
      >
        <header className="runtime-files-header">
          <Icon name="folder" size={21} />
          <div>
            <h2>{t("运行时文件")}</h2>
            <small>{t("浏览运行时电脑，阅读文件")}</small>
          </div>
          <IconButton icon="x" title={t("关闭文件面板")} onClick={onClose} />
        </header>
        <label className="runtime-files-agent">
          {t("运行时电脑")}
          <select
            aria-label={t("文件来源电脑")}
            value={computer}
            onChange={(e) => {
              setSelected(e.target.value);
              if (standalone && navigationRoot !== "/files")
                ctx.go(`/runtimes/${e.target.value}/files`);
            }}
          >
            {!computer && (
              <option value="">{t("请选择可连接的运行时电脑")}</option>
            )}
            {computers.map((r) => (
              <option key={r.id} value={r.id}>
                {r.custom_name || r.name}
              </option>
            ))}
          </select>
        </label>
        {computer ? (
          <FileBrowser
            key={`${ctx.user.id}:${ctx.workspace.id}:${JSON.stringify(scope)}`}
            workspace={ctx.workspace.id}
            identity={ctx.management.client.context}
            scope={scope}
            layout={layout}
          />
        ) : (
          <p className="runtime-files-empty">
            {t("工作区没有可连接的运行时电脑。")}
          </p>
        )}
      </aside>
    </>
  );
}

function FileBrowser({
  workspace,
  identity,
  scope,
  layout,
}: {
  workspace: string;
  identity: Context;
  scope: Scope;
  layout: ReturnType<typeof useFilePanelLayout>;
}) {
  const [binding, setBinding] = useState<Binding | null>(null),
    [root, setRoot] = useState("");
  const [directories, setDirectories] = useState<Record<string, DirectoryPage>>(
    {},
  );
  const [expanded, setExpanded] = useState<Set<string>>(new Set([""]));
  const [busy, setBusy] = useState<Set<string>>(new Set()),
    [error, setError] = useState("");
  const [preview, setPreview] = useState<FilePreview | null>(null),
    [opening, setOpening] = useState("");
  const [failedPath, setFailedPath] = useState("");
  const tree = useRef<HTMLElement>(null);
  const selectedPath = opening || failedPath || preview?.path;
  function returnToTree() {
    setMobilePreview(false);
    requestAnimationFrame(() => {
      const entry = tree.current?.querySelector<HTMLElement>(
        '[aria-current="true"]',
      );
      (entry || tree.current)?.focus({ preventScroll: true });
      entry?.scrollIntoView({ block: "nearest" });
    });
  }
  const [mobilePreview, setMobilePreview] = useState(false);
  const context = `${root}:${binding?.binding_version || ""}`;
  const active = useRef(context);
  active.current = context;
  const mounted = useRef(true),
    requests = useRef(new Set<AbortController>()),
    pending = useRef(new Set<string>()),
    openGeneration = useRef(0),
    bindingRequest = useRef<AbortController | null>(null);
  const cache = useRef(directories);
  cache.current = directories;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      bindingRequest.current?.abort();
      for (const c of requests.current) c.abort();
    };
  }, []);

  async function request<T>(
    data: Record<string, unknown>,
    expected = active.current,
  ): Promise<T> {
    const controller = new AbortController();
    requests.current.add(controller);
    try {
      const result = await queryFiles<T>(workspace, {
        ...jsonBody({ ...scope, ...data }),
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(25000),
        ]),
      });
      if (!mounted.current || active.current !== expected)
        throw new DOMException("Context changed", "AbortError");
      return result;
    } catch (e) {
      if (
        controller.signal.aborted ||
        !mounted.current ||
        active.current !== expected
      )
        throw new DOMException("Context changed", "AbortError");
      if (e && typeof e === "object" && "status" in e && e.status === 0)
        throw Error(t("文件读取失败，请检查连接后重试。"));
      throw e;
    } finally {
      requests.current.delete(controller);
    }
  }
  const fail = (e: unknown) => {
    if (
      mounted.current &&
      !(e instanceof DOMException && e.name === "AbortError")
    )
      setError(errorText(e));
  };
  async function loadBinding() {
    bindingRequest.current?.abort();
    for (const c of requests.current) c.abort();
    const controller = new AbortController();
    bindingRequest.current = controller;
    setError("");
    setBinding(null);
    setRoot("");
    setPreview(null);
    setMobilePreview(false);
    try {
      const data = await queryFiles<Binding>(workspace, {
        ...jsonBody({ ...scope, action: "roots" }),
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(25000),
        ]),
      });
      if (!mounted.current || controller.signal.aborted) return;
      setBinding(data);
      setRoot(data.roots[0]?.id || "");
    } catch (e) {
      if (!controller.signal.aborted) fail(e);
    }
  }
  useEffect(() => {
    void loadBinding();
  }, []);
  async function loadDirectory(path: string, more = false) {
    const key = `${context}:${path}`;
    if (!binding || pending.current.has(key)) return;
    const expected = context,
      previous = cache.current[path];
    pending.current.add(key);
    setBusy((old) => new Set(old).add(path));
    setError("");
    try {
      const page = await request<DirectoryPage>(
        {
          action: "list",
          runtime_id: binding.runtime_id,
          binding_version: binding.binding_version,
          root_id: root,
          path,
          offset: more ? previous?.next_offset : 0,
          ...(more ? { version: previous?.version } : {}),
        },
        expected,
      );
      setDirectories((old) => ({
        ...old,
        [path]: {
          ...page,
          entries: more
            ? [...(old[path]?.entries || []), ...page.entries]
            : page.entries,
        },
      }));
    } catch (e) {
      fail(e);
    } finally {
      pending.current.delete(key);
      if (mounted.current && active.current === expected)
        setBusy((old) => {
          const next = new Set(old);
          next.delete(path);
          return next;
        });
    }
  }
  useEffect(() => {
    for (const c of requests.current) c.abort();
    pending.current.clear();
    setBusy(new Set());
    setDirectories({});
    cache.current = {};
    setExpanded(new Set([""]));
    setPreview(null);
    setOpening("");
    setFailedPath("");
    setMobilePreview(false);
    openGeneration.current++;
    if (root) void loadDirectory("");
  }, [root, binding?.binding_version]);
  async function openFile(path: string) {
    if (!binding) return;
    const generation = ++openGeneration.current;
    setError("");
    setFailedPath("");
    setOpening(path);
    setPreview(null);
    setMobilePreview(true);
    try {
      const value = await request<FilePreview>({
        action: "preview",
        root_id: root,
        runtime_id: binding.runtime_id,
        binding_version: binding.binding_version,
        path,
      });
      if (generation === openGeneration.current) setPreview(value);
    } catch (e) {
      if (
        generation === openGeneration.current &&
        mounted.current &&
        !(e instanceof DOMException && e.name === "AbortError")
      ) {
        setFailedPath(path);
        fail(e);
      }
    } finally {
      if (mounted.current && generation === openGeneration.current)
        setOpening("");
    }
  }
  function toggle(path: string) {
    const opening = !expanded.has(path);
    setExpanded((old) => {
      const next = new Set(old);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
    if (opening && !directories[path]) void loadDirectory(path);
  }
  function folder(path: string, depth: number) {
    const page = directories[path];
    return (
      <ul className="runtime-files-list" aria-label={path || t("项目文件")}>
        {page?.entries.map((entry: FileEntry) => (
          <li key={entry.path}>
            <button
              className={`runtime-files-entry ${selectedPath === entry.path ? "selected" : ""}`}
              style={{ paddingInlineStart: `${12 + depth * 16}px` }}
              aria-expanded={
                entry.kind === "directory"
                  ? expanded.has(entry.path)
                  : undefined
              }
              aria-current={selectedPath === entry.path ? "true" : undefined}
              disabled={!["directory", "file"].includes(entry.kind)}
              onClick={() =>
                entry.kind === "directory"
                  ? toggle(entry.path)
                  : void openFile(entry.path)
              }
            >
              <Icon
                name={
                  entry.kind === "directory"
                    ? expanded.has(entry.path)
                      ? "down"
                      : "right"
                    : entry.kind === "file"
                      ? "file"
                      : "lock"
                }
                size={14}
              />
              {entry.kind === "directory" && <Icon name="folder" size={16} />}
              <span title={entry.name}>{entry.name}</span>
              {entry.kind === "file" && <small>{sizeLabel(entry.size)}</small>}
              {!["directory", "file"].includes(entry.kind) && (
                <small>{t("不可进入")}</small>
              )}
            </button>
            {entry.kind === "directory" &&
              expanded.has(entry.path) &&
              folder(entry.path, depth + 1)}
          </li>
        ))}
        {busy.has(path) && (
          <li className="runtime-files-note" role="status">
            {t("正在读取…")}
          </li>
        )}
        {!busy.has(path) && page?.entries.length === 0 && (
          <li className="runtime-files-note">{t("空目录")}</li>
        )}
        {!busy.has(path) && !page && (
          <li>
            <button
              className="runtime-files-more"
              onClick={() => void loadDirectory(path)}
            >
              {t("重试读取目录")}
            </button>
          </li>
        )}
        {page?.next_offset !== null && page?.next_offset !== undefined && (
          <li>
            <button
              disabled={busy.has(path)}
              className="runtime-files-more"
              onClick={() => void loadDirectory(path, true)}
            >
              {t("加载更多文件")} ({page.entries.length}/{page.total})
            </button>
          </li>
        )}
        {path && page && (
          <li>
            <button
              className="runtime-files-refresh-dir"
              disabled={busy.has(path)}
              onClick={() => void loadDirectory(path)}
            >
              {t("刷新此目录")}
            </button>
          </li>
        )}
      </ul>
    );
  }
  return (
    <>
      <div className="runtime-files-toolbar">
        <div>
          <span className="runtime-files-dot" />
          <span>
            {binding?.machine ||
              (error ? t("电脑连接失败") : t("正在连接电脑…"))}
          </span>
          <small>{t("只读")}</small>
        </div>
        <IconButton
          icon="refresh"
          title={t("刷新文件目录")}
          onClick={() => void loadBinding()}
        />
      </div>
      {error && (
        <div className="runtime-files-error" role="alert">
          {error}
          <button onClick={() => void loadBinding()}>{t("重新连接")}</button>
        </div>
      )}
      {!binding && !error && (
        <p className="runtime-files-empty" role="status">
          {t("正在读取…")}
        </p>
      )}
      {binding && !binding.roots.length && (
        <div className="runtime-files-empty">
          <Icon name="folder" size={36} />
          <h3>{t("电脑文件连接未就绪")}</h3>
          <p>
            {t(
              "请确认电脑在线且运行时属于当前账号。其他电脑需要先连接文件服务。",
            )}
          </p>
        </div>
      )}
      {binding && binding.roots.length > 0 && (
        <>
          <label className="runtime-files-root">
            {t("浏览位置")}
            <select
              aria-label={t("浏览位置")}
              value={root}
              onChange={(e) => setRoot(e.target.value)}
            >
              {binding.roots.map((r) => (
                <option key={r.id} value={r.id}>
                  {t(r.label)}
                </option>
              ))}
            </select>
          </label>
          <div
            className={`runtime-files-body ${mobilePreview ? "show-preview" : ""}`}
          >
            <nav
              ref={tree}
              tabIndex={-1}
              className="runtime-files-tree"
              aria-label={t("文件目录树")}
            >
              {folder("", 0)}
            </nav>
            <ResizeHandle
              className="files-tree-resizer"
              label={t("目录树宽度")}
              value={layout.tree}
              min={140}
              max={layout.treeMax}
              reset={layout.defaults.tree}
              onChange={(value) => layout.change("tree", value)}
            />
            <section
              className="runtime-files-preview"
              aria-label={t("文件预览")}
            >
              <div className="runtime-files-preview-bar">
                <button className="runtime-files-back" onClick={returnToTree}>
                  <Icon name="left" size={16} />
                  {t("返回目录")}
                </button>
                <span className="file-location" title={selectedPath}>
                  {selectedPath ? (
                    <>
                      <small>
                        {binding.roots.find((r) => r.id === root)?.label} /{" "}
                        {selectedPath.slice(
                          0,
                          selectedPath.lastIndexOf("/") + 1,
                        )}
                      </small>
                      <strong>{selectedPath.split("/").at(-1)}</strong>
                    </>
                  ) : (
                    t("文件预览")
                  )}
                </span>
                {preview && (
                  <IconButton
                    icon="refresh"
                    title={t("刷新文件预览")}
                    onClick={() => void openFile(preview.path)}
                  />
                )}
              </div>
              {opening ? (
                <p className="runtime-files-empty" role="status">
                  {t("正在读取…")}
                </p>
              ) : failedPath ? (
                <div className="runtime-files-empty">
                  <Icon name="alert" size={30} />
                  <button
                    className="button"
                    onClick={() => void openFile(failedPath)}
                  >
                    {t("重试预览")}
                  </button>
                </div>
              ) : preview ? (
                <RuntimeReadingPreview
                  key={JSON.stringify([
                    identity.connectionId,
                    identity.principalId,
                    identity.scopeId,
                    identity.generation,
                    scope.computer_id,
                    binding.runtime_id,
                    binding.binding_version,
                    root,
                    preview.path,
                    preview.version,
                  ])}
                  identity={identity}
                  fileKey={JSON.stringify([
                    scope.computer_id,
                    binding.runtime_id,
                    binding.binding_version,
                    root,
                    preview.path,
                  ])}
                  preview={preview}
                  onOpen={(path) => void openFile(path)}
                />
              ) : (
                <div className="runtime-files-empty">
                  <Icon name="file" size={36} />
                  <h3>{t("选择一个文件开始阅读")}</h3>
                  <p>
                    {t("支持 Markdown 和 UTF-8 文本，单个文件最多 2 MiB。")}
                  </p>
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </>
  );
}

function RuntimeReadingPreview({
  identity,
  fileKey,
  preview,
  onOpen,
}: {
  identity: Context;
  fileKey: string;
  preview: FilePreview;
  onOpen: (path: string) => void;
}) {
  const reading = usePreviewReading(
    identity,
    `runtime:${fileKey}`,
    preview.version,
  );
  const [source, setSource] = useState(reading.initial.source);
  const scroll = useReadingScroll<HTMLElement>(
    reading,
    source || preview.kind === "text" ? "source" : "preview",
    !preview.unsupported,
  );
  return (
    <>
      <div className="runtime-files-preview-meta">
        <small>{sizeLabel(preview.size)}</small>
        {preview.kind === "markdown" && preview.text !== undefined && (
          <div
            className="runtime-files-tabs"
            aria-label={t("Markdown 查看方式")}
          >
            <button
              aria-pressed={!source}
              onClick={() => {
                reading.update({ source: false });
                setSource(false);
              }}
            >
              {t("预览")}
            </button>
            <button
              aria-pressed={source}
              onClick={() => {
                reading.update({ source: true });
                setSource(true);
              }}
            >
              {t("源码")}
            </button>
          </div>
        )}
      </div>
      {preview.unsupported ? (
        <p className="runtime-files-empty">{t(preview.unsupported)}</p>
      ) : preview.kind === "markdown" && !source ? (
        <article ref={scroll} className="runtime-files-markdown">
          <Markdown
            remarkPlugins={[remarkGfm]}
            skipHtml
            components={{
              img: ({ alt }) => (
                <span className="runtime-files-image-note">
                  [{t("图片暂不加载")}
                  {alt ? `: ${alt}` : ""}]
                </span>
              ),
              a: ({ href, children }) =>
                /^https?:\/\//i.test(href || "") ? (
                  <a href={href} target="_blank" rel="noopener noreferrer">
                    {children}
                    <span className="sr-only"> ({t("在新窗口打开")})</span>
                  </a>
                ) : (
                  <button
                    className="runtime-files-link"
                    disabled={!markdownFilePath(preview.path, href || "")}
                    onClick={() => {
                      const path = markdownFilePath(preview.path, href || "");
                      if (path) onOpen(path);
                    }}
                  >
                    {children}
                  </button>
                ),
            }}
          >
            {preview.text}
          </Markdown>
        </article>
      ) : (
        <pre
          ref={scroll as import("react").RefObject<HTMLPreElement>}
          className="runtime-files-source"
          tabIndex={0}
        >
          {preview.text}
        </pre>
      )}
    </>
  );
}
