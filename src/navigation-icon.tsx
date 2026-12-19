import { useSyncExternalStore } from "react";
import { getTheme, subscribeTheme } from "./theme";
import { Icon } from "./ui";

// Each silhouette has its own cutouts so selected icons remain legible on both themes.
const symbols: Record<string, [string, string?]> = {
  chat: [
    "M12 3C6.3 3 2 6.6 2 11.4c0 2.8 1.5 5.2 4.1 6.8L5 21.5l4.5-2c.8.2 1.6.3 2.5.3 5.7 0 10-3.6 10-8.4S17.7 3 12 3Z",
    "M8 11h.2M12 11h.2M16 11h.2",
  ],
  bot: [
    "M5 6h14q2 0 2 2v10q0 2-2 2H5q-2 0-2-2V8q0-2 2-2ZM12 6V3h-2M1 11v4M23 11v4",
    "M8.5 11v2M15.5 11v2M10 16h4",
  ],
  users: [
    "M14 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM2 20c0-4 3.6-6 8-6s8 2 8 6ZM17.5 5a3.7 3.7 0 0 1 0 6.7M20 14.8q2.4 1.4 2.4 4",
  ],
  folder: ["M2 6q0-2 2-2h5l2.6 3H20q2 0 2 2v9q0 2-2 2H4q-2 0-2-2Z", "M3 10h18"],
  plug: ["M6 8h12v5a6 6 0 0 1-12 0ZM9 8V3m6 5V3M12 19v3", "M10 12h4"],
  workspace: [
    "M4 7h16q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V9q0-2 2-2ZM8 7V4h8v3",
    "M3 12q9 3 18 0M12 13v3",
  ],
  runtime: [
    "M4 3.5h16q2 0 2 2V15q0 2-2 2H4q-2 0-2-2V5.5q0-2 2-2ZM12 17v4M8 21h8",
    "m10 7.5 5 3-5 3Z",
  ],
  chart: ["M3 12h4v9H3ZM10 3h4v18h-4ZM17 8h4v13h-4Z"],
  browser: [
    "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0Z",
    "m16.5 7.5-2.8 6.2-6.2 2.8 2.8-6.2Z",
  ],
  person: [
    "M16.5 7a4.5 4.5 0 1 1-9 0 4.5 4.5 0 1 1 9 0ZM3.5 21c0-5 3.6-7 8.5-7s8.5 2 8.5 7Z",
  ],
  settings: [
    "M10 2h4l.8 2.6 2 .9 2.5-1.1 2.1 3.5-2 2.1v4l2 2.1-2.1 3.5-2.5-1.1-2 .9L14 22h-4l-.8-2.6-2-.9-2.5 1.1-2.1-3.5 2-2.1v-4l-2-2.1 2.1-3.5 2.5 1.1 2-.9Z",
    "M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Z",
  ],
  alert: ["M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0Z", "M12 7v6m0 3v.2"],
};
const chatIcons: Record<"qq" | "whatsapp", [string, string]> = {
  qq: [
    "M3 10a7 7 0 0 1 7-7h4a7 7 0 0 1 7 7v2a7 7 0 0 1-7 7h-2l-5 3v-3.7A7 7 0 0 1 3 12Z",
    "M8.5 10v1.8M15.5 10v1.8",
  ],
  whatsapp: ["M3.7 16.4A9.5 9.5 0 1 1 7.6 20.3L2 22Z", "M8 9.5h8M8 14h5"],
};
export function NavigationIcon({
  name,
  size = 25,
}: {
  name: string;
  size?: number;
}) {
  const theme = useSyncExternalStore(subscribeTheme, getTheme, getTheme);
  const shape =
    name === "chat" && theme !== "wechat" ? chatIcons[theme] : symbols[name];
  if (!shape) return <Icon name={name} size={size} />;
  return (
    <svg
      className="navigation-glyph"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      stroke="currentColor"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={shape[0]} />
      {shape[1] && (
        <path d={shape[1]} strokeWidth={name === "chat" ? 2.1 : 1.65} />
      )}
    </svg>
  );
}
