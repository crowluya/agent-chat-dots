import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, errorText, jsonBody } from "./api";
import { t } from "./i18n";
import { Button, IconButton } from "./ui";
import type {
  OrcaBot,
  OrcaGroupDraft,
  OrcaOptions,
  OrcaRoomSnapshot,
} from "./orca-chat-model";
import { OrcaAvatar } from "./orca-identity";
import {
  OrcaBotActivitySettings,
  type OrcaBotActivity,
} from "./orca-bot-activity-settings";

function Dialog({
  title,
  className = "",
  children,
  onClose,
}: {
  title: string;
  className?: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className={`orca-dialog ${className}`}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2>{title}</h2>
        <Button onClick={onClose}>{t("关闭")}</Button>
      </header>
      {children}
    </dialog>
  );
}

export function OrcaMembers({
  room,
  bots,
  workspace,
  onOpen,
  onProfile,
  onClose,
}: {
  room: OrcaRoomSnapshot;
  bots: OrcaBot[];
  workspace: string;
  onOpen: (botId: string) => Promise<void>;
  onProfile: (id: string) => void;
  onClose: () => void;
}) {
  const [opening, setOpening] = useState<string>();
  const [error, setError] = useState("");
  async function open(id: string) {
    setOpening(id);
    setError("");
    try {
      await onOpen(id);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setOpening(undefined);
    }
  }
  return (
    <Dialog title={t("群成员")} onClose={onClose}>
      <div className="orca-settings-content">
        {(room.members || []).map((bot) => {
          const editable = bots.some((entry) => entry.id === bot.id && entry.settingsKey);
          return (
            <div key={bot.id} className="orca-roster-entry">
              <button
                type="button"
                className="orca-member-item"
                disabled={!!opening}
                onClick={() => void open(bot.id)}
              >
                <OrcaAvatar name={bot.name} bot={bot} workspace={workspace} />
                <strong>{bot.name}</strong>
                <small>
                  {t(bot.working ? "运行中" : bot.paused ? "已暂停" : "空闲")}
                </small>
              </button>
              <IconButton
                icon={editable ? "settings" : "info"}
                title={t(editable ? "设置 {0}" : "查看 {0} 的资料", [bot.name])}
                disabled={!!opening}
                onClick={() => onProfile(bot.id)}
              />
            </div>
          );
        })}
        {error && <p role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}

export function OrcaGroupSettings({
  room,
  bots,
  workspace,
  save,
  onClose,
}: {
  room: OrcaRoomSnapshot;
  bots: OrcaBot[];
  workspace: string;
  save: (draft: OrcaGroupDraft) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<OrcaGroupDraft>(() => ({
    revision: room.revision!,
    name: room.title,
    botIds: (room.members || []).map((bot) => bot.id),
    replyMode: room.replyMode || { kind: "mentions" },
  }));
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const directory = new Map(
    [...(room.members || []), ...bots].map((bot) => [bot.id, bot]),
  );
  const candidates = bots.filter(
    (bot) =>
      !draft.botIds.includes(bot.id) &&
      bot.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  function changeRoster(botIds: string[]) {
    setDraft((current) => ({
      ...current,
      botIds,
      replyMode:
        current.replyMode.kind === "bot" &&
        !botIds.includes(current.replyMode.botId)
          ? { kind: "mentions" }
          : current.replyMode,
    }));
  }
  function move(index: number, delta: number) {
    const ids = [...draft.botIds];
    [ids[index], ids[index + delta]] = [ids[index + delta], ids[index]];
    changeRoster(ids);
  }
  return (
    <Dialog title={t("群聊 Bot 管理")} onClose={onClose}>
      <form
        className="orca-settings-content"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy || !draft.botIds.length || !draft.name.trim()) return;
          setBusy(true);
          setError("");
          try {
            await save(draft);
            onClose();
          } catch (error) {
            setError(errorText(error));
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={busy}>
          <label>
            {t("群聊名称")}
            <input
              value={draft.name}
              required
              maxLength={80}
              onChange={(event) =>
                setDraft({ ...draft, name: event.target.value })
              }
            />
          </label>
          <label>
            {t("谁来回复")}
            <select
              value={
                draft.replyMode.kind === "bot"
                  ? "bot:" + draft.replyMode.botId
                  : draft.replyMode.kind
              }
              onChange={(event) => {
                const value = event.target.value;
                setDraft({
                  ...draft,
                  replyMode:
                    value === "all" || value === "mentions"
                      ? { kind: value }
                      : { kind: "bot", botId: value.slice(4) },
                });
              }}
            >
              <option value="mentions">{t("仅回复提及")}</option>
              <option value="all">{t("所有 Bot 回复")}</option>
              {draft.botIds.map((id) => (
                <option key={id} value={"bot:" + id}>
                  {directory.get(id)?.name}
                </option>
              ))}
            </select>
          </label>
          <strong>{t("群成员")}</strong>
          <ol className="orca-roster-list">
            {draft.botIds.map((id, index) => {
              const bot = directory.get(id);
              return (
                <li key={id}>
                  <OrcaAvatar
                    name={bot?.name || "Bot"}
                    bot={bot}
                    workspace={workspace}
                  />
                  <span>{bot?.name || "Bot"}</span>
                  <Button
                    title={t("上移")}
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                  >
                    ↑
                  </Button>
                  <Button
                    title={t("下移")}
                    disabled={index === draft.botIds.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    ↓
                  </Button>
                  <Button
                    disabled={draft.botIds.length === 1}
                    onClick={() =>
                      changeRoster(draft.botIds.filter((item) => item !== id))
                    }
                  >
                    {t("移除")}
                  </Button>
                </li>
              );
            })}
          </ol>
          <label>
            {t("搜索可添加的 Bot")}
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          {candidates.map((bot) => (
            <button
              type="button"
              className="orca-member-item"
              key={bot.id}
              disabled={draft.botIds.length === 32}
              onClick={() => changeRoster([...draft.botIds, bot.id])}
            >
              <OrcaAvatar name={bot.name} bot={bot} workspace={workspace} />
              <strong>{bot.name}</strong>
              <small>{t("添加")}</small>
            </button>
          ))}
          {error && <p role="alert">{error}</p>}
          <Button
            type="submit"
            primary
            disabled={!draft.botIds.length || !draft.name.trim()}
          >
            {t("保存")}
          </Button>
        </fieldset>
      </form>
    </Dialog>
  );
}

type Profile = {
  activity?: OrcaBotActivity;
  bot: OrcaBot;
  pictureVersion: { revision: number; epoch: string | null };
  agents: string[];
  launch: { model: string; effort: string };
  soul: string | null;
  signature: string | null;
};
type BotSection = "all" | "picture" | "soul";
type BotDraft = {
  name: string;
  paused: boolean;
  agent: string;
  model: string;
  effort: string;
};
const draftFromProfile = (profile: Profile): BotDraft => ({
  name: profile.bot.name,
  paused: !!profile.bot.paused,
  agent: profile.bot.agent || "",
  ...profile.launch,
});

async function squarePng(file: File) {
  if (
    !/^image\/(png|jpeg|gif|webp|avif)$/.test(file.type) ||
    file.size > 10 * 1024 * 1024
  )
    throw Error(t("请选择 10 MB 以内的图片。"));
  const bitmap = await createImageBitmap(file);
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    if (side < 128) throw Error(t("头像至少需要 128 × 128 像素。"));
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 512;
    canvas
      .getContext("2d")!
      .drawImage(
        bitmap,
        (bitmap.width - side) / 2,
        (bitmap.height - side) / 2,
        side,
        side,
        0,
        0,
        512,
        512,
      );
    return canvas.toDataURL("image/png").slice("data:image/png;base64,".length);
  } finally {
    bitmap.close();
  }
}

type GroupContext = { kind: "orca" | "mixed"; id: string };
type GroupModel = Pick<OrcaOptions, "model" | "effort">;

export function OrcaBotSettings({
  groupContext,
  quick,
  endpoint,
  workspace,
  onSaved,
  onClose,
}: {
  groupContext?: GroupContext;
  quick?: boolean;
  endpoint: string;
  workspace: string;
  onSaved: () => void;
  onClose?: () => void;
}) {
  const [profile, setProfile] = useState<Profile>();
  const [retry, setRetry] = useState(0);
  const [draft, setDraft] = useState<BotDraft>();
  const [soul, setSoul] = useState("");
  const [models, setModels] = useState<OrcaOptions["models"]>();
  const [currentModel, setCurrentModel] = useState<GroupModel>();
  const [modelError, setModelError] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<BotSection>();
  const [savingSection, setSavingSection] = useState<BotSection>();
  const [busy, setBusy] = useState(false);
  async function read(signal?: AbortSignal) {
    const current = await api<Profile>(endpoint + "/bot-profile", workspace, {
      signal,
    });
    setProfile(current);
    setDraft(draftFromProfile(current));
    setSoul(current.soul || "");
  }
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void read(controller.signal).catch((error) => {
      if (!controller.signal.aborted) setError(errorText(error));
    });
    return () => controller.abort();
  }, [endpoint, workspace, retry]);
  const agent = draft?.agent;
  useEffect(() => {
    if (!agent) return;
    const controller = new AbortController();
    setModels(undefined);
    setModelError("");
    setCurrentModel(undefined);
    api<Pick<OrcaOptions, "models"> & Partial<GroupModel>>(endpoint + "/bot-models", workspace, {
      ...jsonBody({ agent, groupContext }),
      signal: controller.signal,
    })
      .then(({ models, model, effort }) => {
        if (controller.signal.aborted) return;
        setModels(models);
        if (groupContext && model !== undefined)
          setCurrentModel({ model, effort: effort || "" });
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setModelError(errorText(error));
          setModels([]);
        }
      });
    return () => controller.abort();
  }, [endpoint, workspace, agent, groupContext?.kind, groupContext?.id]);

  async function save(action: string, body: object, refresh: BotSection) {
    setBusy(true);
    setError("");
    setSavingSection(refresh);
    setSaved(undefined);
    try {
      const result = await api<{
        bot?: OrcaBot;
        pictureVersion?: Profile["pictureVersion"];
        applied?: GroupModel;
      }>(endpoint + "/" + action, workspace, jsonBody(
        action === "bot-profile" && "model" in body && !("agent" in body)
          ? { ...body, groupContext }
          : body,
      ));
      if (result.applied) setCurrentModel(result.applied);
      if (refresh === "all") {
        const saved = await api<Profile>(endpoint + "/bot-profile", workspace);
        setProfile(saved);
        setDraft(draftFromProfile(saved));
        setSoul((value) =>
          value === profile?.soul ? saved.soul || "" : value,
        );
      }
      if (refresh === "picture" && result.bot && result.pictureVersion) {
        const { bot, pictureVersion } = result;
        setProfile((current) => current && { ...current, bot, pictureVersion });
      }
      if (refresh === "soul") {
        const saved = await api<Profile>(endpoint + "/bot-profile", workspace);
        setProfile(
          (current) =>
            current && {
              ...current,
              soul: saved.soul,
              signature: saved.signature,
            },
        );
      }
      onSaved();
      setSaved(refresh);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  const initial = profile && draftFromProfile(profile);
  const changes: Partial<BotDraft> = {};
  if (initial && draft) {
    if (initial.name !== draft.name.trim()) changes.name = draft.name.trim();
    if (initial.paused !== draft.paused) changes.paused = draft.paused;
    if (initial.agent !== draft.agent) changes.agent = draft.agent;
    if (initial.model !== draft.model || initial.effort !== draft.effort)
      Object.assign(changes, {
        model: draft.model,
        effort: draft.effort,
      });
  }
  // Allow reapplying defaults saved before group sessions were synchronized.
  // Editing unrelated fields must not silently change a group's model.
  const needsSync = !!(draft && currentModel && (
    (draft.model && draft.model !== currentModel.model) ||
    (draft.effort && draft.effort !== currentModel.effort)
  ));
  if (draft && needsSync && !Object.keys(changes).length)
    Object.assign(changes, { model: draft.model, effort: draft.effort });
  const profileChanged = Object.keys(changes).length > 0;
  const soulChanged = profile?.soul != null && soul !== profile.soul;
  const saveNotice = (section: BotSection, changed: boolean) => (
    <>
      {savingSection === section && error && <p role="alert">{error}</p>}
      {changed ? (
        <small className="orca-unsaved" role="status">
          {t("未保存的更改")}
        </small>
      ) : saved === section ? (
        <small role="status">
          {section === "picture" ? t("头像已保存") : t("已保存")}
        </small>
      ) : null}
    </>
  );
  const savedModel = models?.find(({ id }) => id === draft?.model);
  const modelFields = draft && (
    <>
      {currentModel && (
        <small role="status">
          {t("本群当前模型 · {0}", [
            [currentModel.model, currentModel.effort].filter(Boolean).join(" · ") || t("使用 Orca 默认值"),
          ])}
        </small>
      )}
      <label>
        {t("默认模型")}
        <select
          disabled={!models}
          value={draft.model}
          onChange={(event) =>
            setDraft({
              ...draft,
              model: event.target.value,
              effort: "",
            })
          }
        >
          <option value="">{t("使用 Orca 默认值")}</option>
          {draft.model && !savedModel && (
            <option value={draft.model}>{draft.model}</option>
          )}
          {models?.map(({ id, label }) => (
            <option value={id} key={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t("默认推理强度")}
        <select
          disabled={!models}
          value={draft.effort}
          onChange={(event) =>
            setDraft({ ...draft, effort: event.target.value })
          }
        >
          <option value="">{t("使用 Orca 默认值")}</option>
          {draft.effort &&
            !savedModel?.efforts.some(
              ({ id }) => id === draft.effort,
            ) && <option value={draft.effort}>{draft.effort}</option>}
          {savedModel?.efforts.map(({ id, label }) => (
            <option value={id} key={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {modelError && <p role="status">{modelError}</p>}
    </>
  );
  const content = (
      <div className="orca-settings-content">
        {!profile || !draft || !initial ? (
          <p role={error ? "alert" : "status"}>
            {error || t("正在读取 Bot 设置…")}
            {error && <Button onClick={() => setRetry((n) => n + 1)}>{t("刷新")}</Button>}
          </p>
        ) : quick ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (profileChanged && !busy)
                void save("bot-profile", { model: draft.model, effort: draft.effort }, "all");
            }}
          >
            <fieldset disabled={busy}>
              {modelFields}
              <Button type="submit" primary disabled={!profileChanged || !models || !!modelError}>
                {t(currentModel && (draft.model || draft.effort)
                  ? "保存并应用到本群"
                  : "保存默认配置")}
              </Button>
              {saveNotice("all", profileChanged)}
            </fieldset>
          </form>
        ) : (
          <>
            <div className="orca-bot-settings-links">
              {[
                ["orca-bot-basic", t("基本设置")],
                ...(profile.activity
                  ? [
                      ["orca-bot-schedule", t("计划")],
                      ["orca-bot-items", t("事项")],
                    ]
                  : []),
                ["orca-bot-purpose", t("用途")],
              ].map(([id, label]) => (
                <Button
                  key={id}
                  onClick={() => {
                    const section = document.getElementById(id);
                    section?.scrollIntoView({ block: "start" });
                    section?.focus({ preventScroll: true });
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (profileChanged) void save("bot-profile", changes, "all");
              }}
            >
              <fieldset id="orca-bot-basic" tabIndex={-1} disabled={busy}>
                <legend>{t("基本设置")}</legend>
                <div className="orca-profile-picture">
                  <OrcaAvatar
                    name={profile.bot.name}
                    bot={profile.bot}
                    workspace={workspace}
                  />
                  <label>
                    {t("上传头像")}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                      onChange={async (event) => {
                        const file = event.currentTarget.files?.[0];
                        event.currentTarget.value = "";
                        if (!file) return;
                        setBusy(true);
                        setSavingSection("picture");
                        setSaved(undefined);
                        setError("");
                        try {
                          await save(
                            "bot-picture",
                            {
                              png: await squarePng(file),
                              ...profile.pictureVersion,
                            },
                            "picture",
                          );
                        } catch (error) {
                          setError(errorText(error));
                          setBusy(false);
                        }
                      }}
                    />
                  </label>
                </div>
                {saveNotice("picture", false)}
                <label>
                  {t("Bot 名称")}
                  <input
                    required
                    maxLength={64}
                    value={draft.name}
                    onChange={(event) =>
                      setDraft({ ...draft, name: event.target.value })
                    }
                  />
                </label>
                <label>
                  {t("智能体")}
                  <select
                    value={draft.agent}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        agent: event.target.value,
                        model: "",
                        effort: "",
                      })
                    }
                  >
                    {profile.agents.map((key) => (
                      <option value={key} key={key}>
                        {key}
                      </option>
                    ))}
                  </select>
                </label>
                {modelFields}
                <label className="orca-active-switch">
                  <input
                    type="checkbox"
                    checked={!draft.paused}
                    onChange={(event) =>
                      setDraft({ ...draft, paused: !event.target.checked })
                    }
                  />
                  {t("启用 Bot")}
                </label>
                <Button
                  type="submit"
                  primary
                  disabled={!draft.name.trim() || !profileChanged}
                >
                  {t("保存 Bot 设置")}
                </Button>
                {saveNotice("all", profileChanged)}
              </fieldset>
            </form>
            {profile.activity && (
              <OrcaBotActivitySettings
                settings={profile.activity}
                busy={busy}
                onSave={async (changes) => {
                  setBusy(true);
                  try {
                    const { activity } = await api<{
                      activity: OrcaBotActivity;
                    }>(endpoint + "/bot-profile", workspace, jsonBody(changes));
                    setProfile(
                      (current) => current && { ...current, activity },
                    );
                  } finally {
                    setBusy(false);
                  }
                }}
              />
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (profile.signature && soul !== profile.soul)
                  void save(
                    "bot-soul",
                    { content: soul, signature: profile.signature },
                    "soul",
                  );
              }}
            >
              <fieldset
                id="orca-bot-purpose"
                tabIndex={-1}
                disabled={busy || profile.soul === null}
              >
                <label>
                  {t("用途 · SOUL.md")}
                  <textarea
                    rows={7}
                    maxLength={49152}
                    value={soul}
                    onChange={(event) => setSoul(event.target.value)}
                  />
                </label>
                {profile.soul === null && (
                  <p>{t("当前配对无法读取 SOUL.md。")}</p>
                )}
                <Button type="submit" disabled={!soulChanged}>
                  {t("保存用途")}
                </Button>
                {saveNotice("soul", soulChanged)}
              </fieldset>
            </form>
          </>
        )}
      </div>
  );
  return onClose ? (
    <Dialog title={t("Bot 设置")} onClose={onClose}>{content}</Dialog>
  ) : content;
}

export type GroupBotView = { id: string; edit?: boolean; quick?: boolean };

export function GroupBotPanel({
  groupContext,
  bot,
  workspace,
  edit,
  quick,
  onOpen,
  onSelect,
  onSaved,
  onClose,
}: {
  bot: OrcaBot;
  workspace: string;
  groupContext?: GroupContext;
  edit?: boolean;
  quick?: boolean;
  onOpen: (id: string) => Promise<void>;
  onSelect?: () => boolean;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(edit);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const settingsKey = editing && bot.settingsKey;
  async function chat() {
    setOpening(true);
    setError("");
    try {
      await onOpen(bot.id);
      onClose();
    } catch (err) {
      setError(errorText(err));
      setOpening(false);
    }
  }
  return (
    <Dialog
      title={settingsKey && quick ? t("切换模型 · {0}", [bot.name]) : t(settingsKey ? "Bot 设置" : "Bot 资料")}
      className={settingsKey ? (quick ? "quote-model-dialog" : "group-bot-settings") : "group-bot-profile"}
      onClose={onClose}
    >
      {settingsKey ? (
        <>
          <div className="group-bot-scope">
            <strong>{t(groupContext ? "本群与 Bot 默认配置" : "全局设置")}</strong>
            <span>{t(groupContext
              ? "指定模型和推理强度会更新 Bot 默认值并应用到本群，其他已有会话不变。"
              : "默认模型和推理强度用于新会话。")}</span>
          </div>
          <OrcaBotSettings
            groupContext={groupContext}
            quick={quick}
            endpoint={"/app/orca/bots/" + settingsKey}
            workspace={workspace}
            onSaved={onSaved}
          />
        </>
      ) : (
        <div className="group-bot-card">
          <OrcaAvatar name={bot.name} bot={bot} workspace={workspace} />
          <h3>{bot.name}</h3>
          <p>
            Orca Bot {bot.agent && " · " + bot.agent} ·{" "}
            {t(bot.paused ? "已暂停" : bot.working ? "运行中" : "已启用")}
          </p>
          <div className="group-bot-actions">
            <Button icon="chat" disabled={opening} onClick={() => void chat()}>
              {t(opening ? "正在打开…" : "开始私聊")}
            </Button>
            {onSelect && (
              <Button
                icon="at"
                disabled={opening || bot.paused}
                onClick={() => {
                  if (onSelect()) onClose();
                  else setError(t("当前无法切换回复成员。"));
                }}
              >
                {t("指定回复")}
              </Button>
            )}
          </div>
          {bot.settingsKey ? (
            <Button primary icon="settings" disabled={opening} onClick={() => setEditing(true)}>
              {t("Bot 设置")}
            </Button>
          ) : (
            <p>{t("你可以与此 Bot 私聊，当前账号没有修改设置的权限。")}</p>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      )}
    </Dialog>
  );
}
