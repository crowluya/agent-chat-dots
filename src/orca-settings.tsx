import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, errorText, jsonBody } from "./api";
import { t } from "./i18n";
import { Button } from "./ui";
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
  children,
  onClose,
}: {
  title: string;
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
      className="orca-dialog"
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
  workspace,
  onOpen,
  onClose,
}: {
  room: OrcaRoomSnapshot;
  workspace: string;
  onOpen: (botId: string) => Promise<void>;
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
        {(room.members || []).map((bot) => (
          <button
            key={bot.id}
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
        ))}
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

export function OrcaBotSettings({
  endpoint,
  workspace,
  onSaved,
  onClose,
}: {
  endpoint: string;
  workspace: string;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [profile, setProfile] = useState<Profile>();
  const [draft, setDraft] = useState<BotDraft>();
  const [soul, setSoul] = useState("");
  const [models, setModels] = useState<OrcaOptions["models"]>();
  const [modelError, setModelError] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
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
    void read(controller.signal).catch((error) => {
      if (!controller.signal.aborted) setError(errorText(error));
    });
    return () => controller.abort();
  }, [endpoint, workspace]);
  const agent = draft?.agent;
  useEffect(() => {
    if (!agent) return;
    const controller = new AbortController();
    setModels(undefined);
    setModelError("");
    api<Pick<OrcaOptions, "models">>(endpoint + "/bot-models", workspace, {
      ...jsonBody({ agent }),
      signal: controller.signal,
    })
      .then((result) => setModels(result.models))
      .catch((error) => {
        if (!controller.signal.aborted) {
          setModelError(errorText(error));
          setModels([]);
        }
      });
    return () => controller.abort();
  }, [endpoint, workspace, agent]);

  async function save(
    action: string,
    body: object,
    refresh: "all" | "picture" | "soul",
  ) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const result = await api<{
        bot?: OrcaBot;
        pictureVersion?: Profile["pictureVersion"];
      }>(endpoint + "/" + action, workspace, jsonBody(body));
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
      setStatus(t("已保存"));
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  const initial = profile && draftFromProfile(profile);
  const savedModel = models?.find(({ id }) => id === draft?.model);
  return (
    <Dialog title={t("Bot 设置")} onClose={onClose}>
      <div className="orca-settings-content">
        {!profile || !draft || !initial ? (
          <p role={error ? "alert" : "status"}>
            {error || t("正在读取 Bot 设置…")}
          </p>
        ) : (
          <>
            {profile.activity && (
              <div className="orca-bot-settings-links">
                {[
                  ["orca-bot-schedule", t("计划")],
                  ["orca-bot-items", t("事项")],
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
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const body: Partial<BotDraft> = {};
                if (initial.name !== draft.name.trim())
                  body.name = draft.name.trim();
                if (initial.paused !== draft.paused) body.paused = draft.paused;
                if (initial.agent !== draft.agent) body.agent = draft.agent;
                if (
                  initial.model !== draft.model ||
                  initial.effort !== draft.effort
                )
                  Object.assign(body, {
                    model: draft.model,
                    effort: draft.effort,
                  });
                if (Object.keys(body).length)
                  void save("bot-profile", body, "all");
              }}
            >
              <fieldset disabled={busy}>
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
                  disabled={
                    !draft.name.trim() ||
                    JSON.stringify(initial) === JSON.stringify(draft)
                  }
                >
                  {t("保存 Bot 设置")}
                </Button>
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
              <fieldset disabled={busy || profile.soul === null}>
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
                <Button type="submit" disabled={soul === profile.soul}>
                  {t("保存用途")}
                </Button>
              </fieldset>
            </form>
            {status && <p role="status">{status}</p>}
            {error && <p role="alert">{error}</p>}
          </>
        )}
      </div>
    </Dialog>
  );
}
