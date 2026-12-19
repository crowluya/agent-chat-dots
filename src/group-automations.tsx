import { t as translate } from "./i18n.ts";
import { useState } from "react";
import { api, errorText, jsonBody, dateLabel, type Group } from "./api";
import type { AppContext } from "./live";
import { Button, Icon, Modal } from "./ui";
import { useNative } from "./use-native";
type Automation = {
  id: string;
  title: string;
  description?: string;
  status: string;
  execution_mode: string;
  next_run_at?: string;
};
type Binding = NonNullable<Group["automations"]>[number];
async function library(ctx: AppContext) {
  const autopilots: Automation[] = [];
  for (let offset = 0; offset < 2000; offset += 100) {
    const page = await api<{ autopilots: Automation[] }>(
      `/api/autopilots?limit=100&offset=${offset}`,
      ctx.workspace.id,
    );
    if (!Array.isArray(page.autopilots))
      throw Error(translate("自动化列表格式无效"));
    autopilots.push(...page.autopilots);
    if (page.autopilots.length < 100) return { autopilots };
  }
  throw Error(translate("自动化列表过大，请先在工作台整理后重试。"));
}
export function GroupAutomationSummary({
  ctx,
  group,
  onEdit,
}: {
  ctx: AppContext;
  group: Group;
  onEdit: () => void;
}) {
  const [syncing, setSyncing] = useState(false),
    [syncError, setSyncError] = useState("");
  const status = useNative<{
    bindings: (Binding & {
      error?: string;
      checked_at?: string;
      pending?: number;
      title?: string;
      automation_status?: string;
    })[];
  }>(
    group.record_backend === "issue"
      ? `/app/groups/${group.id}/automations`
      : null,
    ctx,
    { bindings: [] },
    group.revision,
  );
  if (group.record_backend !== "issue")
    return <p>{translate("请先升级群记录，再关联自动化结果。")}</p>;
  return (
    <div className="group-automation-summary">
      <p>{translate("每次结果直接显示在群里，执行 Issue 保持独立。")}</p>
      {(group.automations || []).map((b) => {
        const s = status.data.bindings?.find((s) => s.id === b.id);
        return (
          <div className="automation-subscription-state" key={b.id}>
            <Icon name="zap" size={15} />
            <span>
              <strong>{s?.title || b.title || translate("自动化")}</strong>
              {s?.error ||
                (b.enabled
                  ? s?.pending
                    ? translate("等待自动化执行或报告完成")
                    : s?.automation_status === "paused"
                      ? translate("自动化已暂停，本群保留订阅")
                      : translate("已开启结果推送")
                  : translate("已暂停本群推送"))}
              {s?.checked_at && (
                <small>
                  {translate("最近同步")}
                  {dateLabel(s.checked_at, true)}
                </small>
              )}
            </span>
            <button
              onClick={() =>
                ctx.go(`/workspace/automations?automation=${b.id}`)
              }
            >
              {translate("查看")}
            </button>
          </div>
        );
      })}
      {!group.automations?.length && (
        <small>{translate("尚未关联自动化")}</small>
      )}
      {(status.error || syncError) && (
        <small role="alert">
          {syncError || translate("自动化推送状态暂时无法读取")}
        </small>
      )}
      {!!group.automations?.length && (
        <Button
          icon="refresh"
          disabled={syncing}
          onClick={() => {
            setSyncing(true);
            setSyncError("");
            void api(
              `/app/groups/${group.id}/automations/sync`,
              ctx.workspace.id,
              jsonBody({}),
            )
              .then(() =>
                ctx.notify(
                  translate("已请求同步结果，不会触发新的自动化运行。"),
                ),
              )
              .catch((e) => setSyncError(errorText(e)))
              .finally(() => setSyncing(false));
          }}
        >
          {translate("同步已有结果")}
        </Button>
      )}
      <Button icon="zap" onClick={onEdit}>
        {translate("管理群自动化")}
        {group.automations?.length ? `（${group.automations.length}）` : ""}
      </Button>
    </div>
  );
}
export function GroupAutomationsDialog({
  ctx,
  group,
  onClose,
  onSaved,
}: {
  ctx: AppContext;
  group: Group;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const [current, setCurrent] = useState(group),
    [selected, setSelected] = useState(group.automations || []),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0);
  const available = useNative(
    "/api/autopilots?limit=100",
    ctx,
    { autopilots: [] as Automation[] },
    revision,
    () => library(ctx),
  );
  const rows: Automation[] = [
    ...available.data.autopilots,
    ...selected
      .filter((b) => !available.data.autopilots.some((a) => a.id === b.id))
      .map((b) => ({
        id: b.id,
        title: translate("自动化信息暂不可读"),
        status: "unknown",
        execution_mode: "",
      })),
  ];
  return (
    <Modal title={translate("群自动化")} onClose={onClose} wide>
      <div className="group-automations-editor">
        <p>
          {translate(
            "可关联多个 Autopilot，从关联后的新运行开始接收结果。报告独立保存，不追加到群记录 Issue，不创建群记录的子 Issue。",
          )}
        </p>
        <small>
          {translate(
            "本群暂停推送或取消关联，不会停止自动化在其他位置的执行。暂停期间的新结果会在恢复推送后补发。",
          )}
        </small>
        <small>
          {translate(
            "定时执行由 Multica 托管，不需要网页常开。服务离线或登录过期期间的结果，重新登录后补同步到本群。",
          )}
        </small>
        <div className="automation-editor-actions">
          <Button
            icon="plus"
            onClick={() => {
              onClose();
              ctx.go("/workspace/automations?new=1");
            }}
          >
            {translate("新建自动化")}
          </Button>
          <Button
            disabled={busy}
            icon="refresh"
            onClick={() => setRevision((v) => v + 1)}
          >
            {translate("刷新列表")}
          </Button>
        </div>
        {available.loading && (
          <p role="status">{translate("正在读取自动化…")}</p>
        )}
        {available.error && <p role="alert">{available.error}</p>}
        {rows.map((a) => {
          const binding = selected.find((b) => b.id === a.id);
          return (
            <article className="group-automation-option" key={a.id}>
              <label>
                <input
                  type="checkbox"
                  disabled={
                    busy ||
                    current.status === "archived" ||
                    (!binding && selected.length >= 10)
                  }
                  checked={!!binding}
                  onChange={(e) =>
                    setSelected((old) =>
                      e.target.checked
                        ? [...old, { id: a.id, enabled: true, since: "" }]
                        : old.filter((b) => b.id !== a.id),
                    )
                  }
                />
                <span>
                  <strong>{a.title}</strong>
                  <small>
                    {a.status === "active"
                      ? translate("自动化已启用")
                      : a.status === "paused"
                        ? translate("自动化已暂停")
                        : translate("状态待核对")}{" "}
                    ·{" "}
                    {a.execution_mode === "run_only"
                      ? translate("仅运行")
                      : translate("独立 Issue")}
                    {a.next_run_at
                      ? translate(" · 下次 {0}", [
                          dateLabel(a.next_run_at, true),
                        ])
                      : ""}
                  </small>
                </span>
              </label>
              {binding && (
                <label className="automation-delivery-toggle">
                  <input
                    type="checkbox"
                    disabled={busy || current.status === "archived"}
                    checked={binding.enabled}
                    onChange={(e) =>
                      setSelected((old) =>
                        old.map((b) =>
                          b.id === a.id
                            ? { ...b, enabled: e.target.checked }
                            : b,
                        ),
                      )
                    }
                  />
                  <span>
                    {translate("推送到本群")}
                    <small>{translate("群成员可见，订阅不会启动新运行。")}</small>
                  </span>
                </label>
              )}
              <button
                onClick={() => {
                  onClose();
                  ctx.go(`/workspace/automations?automation=${a.id}`);
                }}
              >
                {translate("查看配置")}
              </button>
            </article>
          );
        })}
        {!available.loading && !available.error && !rows.length && (
          <p>{translate("还没有自动化，可先新建，再返回本群关联。")}</p>
        )}
        {error && (
          <p className="inline-error" role="alert">
            {translate(error)}
          </p>
        )}
        <div className="modal-actions">
          <Button
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void api<Group>(`/app/groups/${group.id}`, ctx.workspace.id)
                .then((g) => {
                  setCurrent(g);
                  setSelected(g.automations || []);
                  setError("");
                })
                .catch((e) => setError(errorText(e)))
                .finally(() => setBusy(false));
            }}
          >
            {translate("重新载入群设置")}
          </Button>
          <Button
            disabled={busy || current.status === "archived"}
            primary
            onClick={() => {
              setBusy(true);
              setError("");
              void api<Group>(
                `/app/groups/${group.id}`,
                ctx.workspace.id,
                jsonBody(
                  {
                    automations: selected.map(({ id, enabled }) => ({
                      id,
                      enabled,
                    })),
                    expected_revision: current.revision || 0,
                  },
                  "PATCH",
                ),
              )
                .then(async (g) => {
                  setCurrent(g);
                  await onSaved();
                  onClose();
                })
                .catch((e) => setError(errorText(e)))
                .finally(() => setBusy(false));
            }}
          >
            {translate("保存关联（")}
            {selected.length}/10）
          </Button>
        </div>
      </div>
    </Modal>
  );
}
