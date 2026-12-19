import { useEffect, useState } from "react";
import { api, jsonBody } from "./api";
import { sessionIdentity } from "./browser-session";
import type { OrcaBot } from "./orca-chat-model";
import { t } from "./i18n";
import { Avatar } from "./ui";

const mascots = new Set(
  "A1 B1 D1 E1 F1 G1 H1 H2 I1 J1 K2 L2 M1 N1 O1 P3 Q1 R3 S2 T1".split(" "),
);
const pictures = new Map<string, Promise<string>>();

export function OrcaAvatar({
  name,
  bot,
  workspace,
  image,
}: {
  name: string;
  bot?: OrcaBot;
  workspace: string;
  image?: string | null;
}) {
  const avatar = bot?.avatar || "";
  const key =
    avatar.startsWith("upload:") && bot && sessionIdentity()?.generation
      ? JSON.stringify([
          sessionIdentity()?.generation,
          workspace,
          bot.id,
          avatar,
        ])
      : undefined;
  const [loaded, setLoaded] = useState<{ key: string; url: string }>();
  useEffect(() => {
    if (!key || !bot) return;
    let active = true;
    let pending = pictures.get(key);
    if (!pending) {
      pending = api<{ png: string | null }>("/app/orca/bot-avatar", workspace, {
        ...jsonBody({ botId: bot.id }),
        requestPriority: "background",
      }).then(({ png }) => (png ? "data:image/png;base64," + png : ""));
      pictures.set(key, pending);
      if (pictures.size > 16) pictures.delete(pictures.keys().next().value!);
      pending.catch(() => pictures.delete(key));
    }
    pending
      .then((url) => {
        if (active) setLoaded({ key, url });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [key, bot?.id, workspace]);
  const mascot = /^mascot:([A-Z][0-9])$/.exec(avatar)?.[1];
  const url =
    (key && loaded?.key === key ? loaded.url : "") ||
    (mascot && mascots.has(mascot)
      ? "/orca-mascots/" + mascot + ".webp"
      : "") ||
    (image && /^(?:https?:\/\/|\/[^/])/i.test(image) ? image : "");
  if (url)
    return (
      <span className="avatar orca-avatar" aria-hidden="true">
        <img src={url} alt="" />
      </span>
    );
  if (avatar && !avatar.includes(":"))
    return (
      <span className="avatar orca-avatar" aria-hidden="true">
        {avatar}
      </span>
    );
  return <Avatar name={name} />;
}

export function OrcaGroupAvatar({
  members,
  name,
  workspace,
}: {
  members?: OrcaBot[];
  name: string;
  workspace: string;
}) {
  if (!members?.length) return <OrcaAvatar name={name} workspace={workspace} />;
  return (
    <span className="orca-avatar-stack" aria-hidden="true">
      {members.slice(0, 3).map((bot) => (
        <OrcaAvatar
          key={bot.id}
          name={bot.name}
          bot={bot}
          workspace={workspace}
        />
      ))}
    </span>
  );
}

export function GroupBotAvatar({
  bot,
  name,
  workspace,
  onProfile,
}: {
  bot?: OrcaBot;
  name: string;
  workspace: string;
  onProfile?: (id: string) => void;
}) {
  const avatar = <OrcaAvatar name={name} bot={bot} workspace={workspace} />;
  if (!bot || !onProfile) return avatar;
  return (
    <button
      type="button"
      className="group-bot-avatar"
      aria-label={t("查看 {0} 的资料", [bot.name])}
      aria-haspopup="dialog"
      onClick={() => onProfile(bot.id)}
    >
      {avatar}
    </button>
  );
}
