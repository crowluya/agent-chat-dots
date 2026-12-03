// Core resource notifications carry only application identity and opaque IDs.
// Runtime/chat/tool frames stay inside the explicitly enabled Multica extension.
export function multicaEvents(message, context, extensions = true) {
  if (!message || typeof message.type !== "string") return [];
  if (message.type === "auth_ack")
    return [{ type: "connection.ready", context }];
  const frames = [];
  const match = message.type.match(/^(issue|comment|agent|project):/);
  if (match) {
    const kind = match[1];
    const payload = message.payload;
    const candidate =
      payload?.[`${kind}_id`] ?? payload?.[kind]?.id ?? payload?.id;
    frames.push({
      type: "resource.changed",
      context,
      resource: { kind, id: typeof candidate === "string" ? candidate : null },
    });
  }
  if (extensions && !match)
    frames.push({
      type: "extension.event",
      context,
      extension: "multica",
      event: message,
    });
  return frames;
}
