export function orcaRoomDelta(previous, current) {
  const oldRows = new Map(previous.messages.map((row) => [row.id, row]));
  const changes = [];
  for (const row of current.messages) {
    const old = oldRows.get(row.id);
    if (!old) {
      changes.push({ row });
      continue;
    }
    const { text, ...metadata } = row;
    const { text: base, ...oldMetadata } = old;
    if (JSON.stringify(metadata) !== JSON.stringify(oldMetadata))
      changes.push({ row });
    else if (text !== base)
      changes.push(
        text.startsWith(base)
          ? { id: row.id, from: base.length, append: text.slice(base.length) }
          : { row },
      );
  }
  const order = current.messages.map((row) => row.id);
  const changedOrder =
    order.length !== previous.messages.length ||
    order.some((id, index) => id !== previous.messages[index].id);
  const fields = {};
  for (const key of new Set([
    ...Object.keys(previous),
    ...Object.keys(current),
  ])) {
    if (
      key !== "messages" &&
      JSON.stringify(previous[key]) !== JSON.stringify(current[key])
    )
      fields[key] = current[key] ?? null;
  }
  if (!changes.length && !changedOrder && !Object.keys(fields).length) return;
  return {
    type: "orca-delta",
    fields,
    changes,
    ...(changedOrder && { order }),
  };
}
