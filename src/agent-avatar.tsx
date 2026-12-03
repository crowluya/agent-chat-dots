import { t as translate } from "./i18n.ts";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { avatarSource } from "./avatar-model";
import type { Agent } from "./api";
import { Icon } from "./ui";

const Directory = createContext<{ agents: Agent[]; workspace: string }>({
  agents: [],
  workspace: "",
});
export function AgentAvatarProvider({
  agents,
  workspace,
  children,
}: {
  agents: Agent[];
  workspace: string;
  children: ReactNode;
}) {
  return (
    <Directory.Provider value={{ agents, workspace }}>
      {children}
    </Directory.Provider>
  );
}
// Mirrors Multica ActorAvatar + parseAvatarEmoji. Resolve current identity by
// agent_id even for historical rows; reset image failures when the URL changes.
export function AgentAvatar({
  agent,
  agentID,
  size = "",
}: {
  agent?: Agent;
  agentID?: string;
  size?: string;
}) {
  const directory = useContext(Directory);
  const current =
    directory.agents.find((a) => a.id === (agentID || agent?.id)) || agent;
  const raw = current?.avatar_url;
  const source = avatarSource(raw);
  const emoji = source.kind === "emoji" ? source.value : "";
  const relative = raw?.startsWith("/") && !raw.startsWith("//");
  const src = relative
    ? `/app/agent-avatar/${current?.id}?workspace_id=${encodeURIComponent(directory.workspace)}&v=${encodeURIComponent(raw || "")}`
    : source.kind === "image"
      ? source.value
      : "";
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [raw, directory.workspace]);
  return (
    <span
      className={`avatar native-agent-avatar ${size}`}
      data-agent-id={current?.id || agentID}
      aria-label={current?.name || translate("智能体")}
    >
      {emoji ? (
        <span role="img" aria-label={current?.name}>
          {emoji}
        </span>
      ) : src && !failed ? (
        <img
          src={src}
          alt={current?.name || translate("智能体")}
          onError={() => setFailed(true)}
        />
      ) : (
        <Icon name="bot" size={size === "small" ? 19 : 26} />
      )}
    </span>
  );
}
