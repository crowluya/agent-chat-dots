export function avatarSource(raw?: string | null): {
  kind: "emoji" | "image" | "default";
  value: string;
} {
  if (raw?.startsWith("emoji:") && raw.slice(6).trim())
    return { kind: "emoji", value: raw.slice(6).trim() };
  if (raw?.startsWith("/uploads/"))
    return {
      kind: "image",
      value: `/app/avatar?path=${encodeURIComponent(raw)}`,
    };
  if (
    raw &&
    (/^https?:\/\//i.test(raw) ||
      /^data:image\/(png|jpeg|gif|webp|avif|svg\+xml)[;,]/i.test(raw))
  )
    return { kind: "image", value: raw };
  return { kind: "default", value: "" };
}
