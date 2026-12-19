import { boundStorageKey } from "./bound-storage";
import { t as translate } from "./i18n.ts";
import { useEffect, useState } from "react";
import type { AppContext } from "./live";
import { api, errorText, statusText, type Issue } from "./api";
import { Avatar, Button, Icon, SearchBox } from "./ui";

export { usePreference } from "./scoped-preference";
import { usePreference } from "./scoped-preference";
const entries = [
  ["工具中心", "plug", "/tools/mcp"],
  ["MCP 服务", "box", "/tools/mcp"],
  ["Skills 技能", "layers", "/tools/skills"],
  ["最近使用", "clock", "/discover/recent"],
  ["我的常用", "pin", "/discover/favorites"],
  ["工作台", "workspace", "/desk"],
  ["Projects", "folder", "/workspace/projects"],
  ["Autopilots", "zap", "/workspace/automations"],
  ["Issues", "file", "/workspace/issues"],
];
export function MobilePages({
  ctx,
  path,
  onSettings,
}: {
  ctx: AppContext;
  path: string;
  onSettings: () => void;
}) {
  const [favorites, setFavorites] = usePreference<string[]>(
    ctx,
    "favorites",
    [],
  );
  const [recent] = usePreference<string[]>(ctx, "recent", []);
  const [search, setSearch] = useState("");
  const [remote, setRemote] = useState<{
    issues: Issue[];
    automations: { id: string; title: string; status: string }[];
    error: string;
  }>({ issues: [], automations: [], error: "" });
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (path !== "/desk") return;
    const controller = new AbortController();
    setLoading(true);
    void Promise.all([
      api<{ issues: Issue[] }>("/api/issues?limit=20", ctx.workspace.id, {
        signal: controller.signal,
      }),
      api<{ autopilots: { id: string; title: string; status: string }[] }>(
        "/api/autopilots",
        ctx.workspace.id,
        { signal: controller.signal },
      ),
    ])
      .then(([issues, automations]) => {
        if (!controller.signal.aborted)
          setRemote({
            issues: issues.issues,
            automations: automations.autopilots,
            error: "",
          });
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setRemote({ issues: [], automations: [], error: errorText(e) });
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [path, ctx.workspace.id, ctx.dataVersion, retry]);
  const row = (
    label: string,
    icon: string,
    target: string,
    detail = "",
    star = false,
  ) => (
    <div className="mobile-menu-row" key={target + label}>
      <button onClick={() => ctx.go(target)}>
        <Icon name={icon} />
        <strong>{translate(label)}</strong>
        <small>{translate(detail)}</small>
        <Icon name="right" size={17} />
      </button>
      {star && (
        <button
          className="favorite-toggle"
          aria-label={`${favorites.includes(target) ? translate("取消常用") : translate("设为常用")}${label}`}
          aria-pressed={favorites.includes(target)}
          onClick={() =>
            setFavorites(
              favorites.includes(target)
                ? favorites.filter((p) => p !== target)
                : [...favorites, target],
            )
          }
        >
          <Icon name={favorites.includes(target) ? "pin" : "plus"} size={17} />
        </button>
      )}
    </div>
  );
  if (path.startsWith("/me"))
    return (
      <main id="main-content" className="mobile-home">
        <h1>{translate("我")}</h1>
        <button className="mobile-profile" onClick={onSettings}>
          <Avatar name={ctx.user.name} size="large" />
          <span>
            <strong>{ctx.user.name}</strong>
            <small>{ctx.workspace.name}</small>
          </span>
          <Icon name="right" />
        </button>
        <section className="mobile-menu">
          {row(
            translate("运行时"),
            "runtime",
            "/runtimes",
            translate("{0} 台在线", [
              ctx.runtimes.filter((r) => r.status === "online").length,
            ]),
          )}
        </section>
        <section className="mobile-menu mobile-statistics">
          {row(
            translate("用量分析"),
            "chart",
            "/statistics/usage",
            translate("Token 趋势与排行"),
          )}
          {row(
            translate("额度信息"),
            "database",
            "/statistics/quota",
            translate("余额与重置时间"),
          )}
          {row(
            "Coding Plan",
            "shield",
            "/statistics/quota",
            translate("服务商套餐额度"),
          )}
        </section>
        <section className="mobile-menu">
          <button className="mobile-settings" onClick={onSettings}>
            <Icon name="settings" />
            {translate("设置")}
            <Icon name="right" />
          </button>
        </section>
      </main>
    );
  if (path === "/desk")
    return (
      <main id="main-content" className="mobile-home">
        <h1>{translate("工作台")}</h1>
        <h2>Projects</h2>
        <section className="mobile-menu">
          {ctx.projects
            .slice(0, 5)
            .map((p) =>
              row(
                p.title,
                "folder",
                `/chat/system/projects/${p.id}`,
                statusText[p.status] || p.status,
              ),
            )}
          {!ctx.projects.length && <p>{translate("暂无项目")}</p>}
          {row(translate("全部项目"), "folder", "/workspace/projects")}
        </section>
        {loading && <p role="status">{translate("正在加载工作台…")}</p>}
        {remote.error && (
          <p role="alert">
            {remote.error}
            <Button onClick={() => setRetry((v) => v + 1)}>
              {translate("重试")}
            </Button>
          </p>
        )}
        <h2>Autopilots</h2>
        <section className="mobile-menu">
          {remote.automations
            .slice(0, 5)
            .map((a) =>
              row(
                a.title,
                "zap",
                `/workspace/automations?automation=${a.id}`,
                statusText[a.status] || a.status,
              ),
            )}
          {!loading && !remote.error && !remote.automations.length && (
            <p>{translate("暂无自动化")}</p>
          )}
          {row(translate("全部自动化"), "zap", "/workspace/automations")}
        </section>
        <h2>Issues</h2>
        <section className="mobile-menu">
          {remote.issues
            .slice(0, 5)
            .map((i) =>
              row(
                `${i.identifier || ""} ${i.title}`,
                "file",
                `/workspace/issues?issue=${i.id}`,
                statusText[i.status] || i.status,
              ),
            )}
          {!loading && !remote.error && !remote.issues.length && (
            <p>{translate("暂无 Issue")}</p>
          )}
          {row(translate("全部 Issues 与筛选"), "file", "/workspace/issues")}
        </section>
      </main>
    );
  const subset = path.endsWith("/recent")
    ? [
        ...new Map(
          entries
            .filter((e) =>
              recent.some((p) => p === e[2] || p.startsWith(e[2] + "/")),
            )
            .map((e) => [e[2], e]),
        ).values(),
      ]
    : path.endsWith("/favorites")
      ? [
          ...new Map(
            entries
              .filter((e) => favorites.includes(e[2]))
              .map((e) => [e[2], e]),
          ).values(),
        ]
      : entries;
  const matches = subset.filter(([label]) =>
    [label, translate(label)].some((value) =>
      value.toLowerCase().includes(search.trim().toLowerCase()),
    ),
  );
  return (
    <main id="main-content" className="mobile-home">
      <h1>
        {path.endsWith("/recent")
          ? translate("最近使用")
          : path.endsWith("/favorites")
            ? translate("我的常用")
            : translate("发现")}
      </h1>
      <SearchBox
        value={search}
        onChange={setSearch}
        placeholder={translate("搜索发现入口…")}
      />
      <section className="mobile-menu">
        {!!subset.length && !matches.length && (
          <p className="list-empty" role="status">
            {translate("没有匹配结果")}
          </p>
        )}
        {matches.map(([label, icon, target]) =>
          row(label, icon, target, "", true),
        )}
        {!subset.length && (
          <p>{translate("暂无记录，请从发现页访问或添加常用。")}</p>
        )}
      </section>
    </main>
  );
}
