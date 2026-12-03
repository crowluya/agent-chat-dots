import { randomUUID } from "node:crypto";

const own = (value, key) => Object.hasOwn(value, key);

export function messageText(item) {
  const body = item?.body;
  return body?.kind === "message" && Array.isArray(body.blocks)
    ? body.blocks
        .filter(
          (block) => block.type === "text" && typeof block.text === "string",
        )
        .map((block) => block.text)
        .join("\n")
    : "";
}

export function turnLifecycle(item) {
  if (item?.body?.kind === "turn") return item.body;
  return item?.body?.turnLifecycle;
}

export function mergeSubmissions(base = [], incoming = []) {
  const byKey = new Map();
  const put = (sub) => {
    if (!sub || typeof sub !== "object") return;
    const clientId =
      typeof sub.clientMessageId === "string" && sub.clientMessageId
        ? sub.clientMessageId
        : "";
    const queuedId =
      typeof sub.queuedMessageId === "string" && sub.queuedMessageId
        ? sub.queuedMessageId
        : "";
    const key = clientId || (queuedId ? "queued:" + queuedId : "");
    if (!key) return;
    const queuedKey = queuedId ? "queued:" + queuedId : "";
    const previous =
      byKey.get(key) ||
      (clientId && queuedKey ? byKey.get(queuedKey) : undefined);
    if (clientId && queuedKey) byKey.delete(queuedKey);
    if (!previous) {
      byKey.set(key, sub);
      return;
    }
    byKey.set(key, {
      ...previous,
      ...sub,
      clientMessageId: clientId || previous.clientMessageId,
      queuedMessageId: queuedId || previous.queuedMessageId,
    });
  };
  for (const sub of base || []) put(sub);
  for (const sub of incoming || []) put(sub);
  return [...byKey.values()];
}

export function mergeJournalItems(older = [], newer = [], limit = 640) {
  const rows = new Map();
  for (const item of older || []) {
    if (item?.itemId) rows.set(item.itemId, item);
  }
  for (const item of newer || []) {
    if (!item?.itemId) continue;
    const previous = rows.get(item.itemId);
    if (
      previous &&
      typeof item.revision === "number" &&
      typeof previous.revision === "number" &&
      item.revision < previous.revision
    )
      continue;
    rows.set(item.itemId, item);
  }
  const sorted = [...rows.values()].sort(
    (a, b) => (a.sequence ?? 0) - (b.sequence ?? 0),
  );
  const items = sorted.slice(-limit);
  return { items, trimmed: sorted.length > items.length };
}

export function mergeJournalFrame(page, frame) {
  const queue = {
    ...(own(frame, "queuedMessages") && {
      queuedMessages: frame.queuedMessages,
    }),
    ...(own(frame, "queuePause") && { queuePause: frame.queuePause }),
  };
  if (frame.type === "snapshot" || frame.type === "reset") {
    if (!frame.page || !Array.isArray(frame.page.items))
      throw Error("Orca journal snapshot invalid");
    return Object.keys(queue).length ? { ...frame.page, ...queue } : frame.page;
  }
  if (frame.type !== "batch" || !page) return page;
  const batch = frame.batch;
  if (!batch || batch.cursor?.epoch !== page.epoch)
    throw Error("Orca journal epoch changed");
  const rows = new Map(page.items.map((item) => [item.itemId, item]));
  for (const id of batch.removedItemIds || []) rows.delete(id);
  for (const item of batch.items || []) {
    const previous = rows.get(item.itemId);
    // Orca publishes live text at the saved row's revision and journal cursor.
    if (previous && item.revision < previous.revision) continue;
    if (!own(item, "textAppend")) {
      rows.set(item.itemId, item);
      continue;
    }
    const { textAppend, ...row } = item;
    const { from, text } = textAppend;
    const base = messageText(previous);
    if (
      !previous ||
      !Number.isSafeInteger(from) ||
      from < 0 ||
      typeof text !== "string" ||
      row.body?.blocks?.length !== 1 ||
      row.body.blocks[0]?.type !== "text"
    )
      throw Error("Orca journal text base changed");
    if (base.length !== from) {
      // A repeated frame can already be part of the text held at this revision.
      if (
        previous.revision === row.revision &&
        base.length >= from + text.length &&
        base.slice(from, from + text.length) === text
      )
        continue;
      throw Error("Orca journal text base changed");
    }
    rows.set(row.itemId, {
      ...row,
      body: {
        ...row.body,
        blocks: [{ ...row.body.blocks[0], text: base + text }],
      },
    });
  }
  const items = [...rows.values()]
    .sort((a, b) => a.sequence - b.sequence)
    .slice(-640);
  const trimmed = rows.size > items.length;
  let submissions = page.submissions;
  if (Array.isArray(batch.submissions) && batch.submissions.length) {
    submissions = mergeSubmissions(submissions, batch.submissions);
  }
  if (Array.isArray(frame.submissions) && frame.submissions.length) {
    submissions = mergeSubmissions(submissions, frame.submissions);
  }
  return {
    ...page,
    ...queue,
    items,
    ...(submissions && { submissions }),
    liveCursor: batch.cursor,
    ...(own(frame, "fence") && { fence: frame.fence }),
    ...(trimmed && {
      hasOlder: true,
      window: {
        ...page.window,
        nextCursor: { epoch: page.epoch, sequence: items[0].sequence },
      },
    }),
    ...(own(frame, "working") && { working: frame.working }),
    ...(own(frame, "latestTurn") && { latestTurn: frame.latestTurn }),
    ...(own(frame, "actionablePromptIds") && {
      actionablePromptIds: frame.actionablePromptIds,
    }),
  };
}

export function listenJournal(
  paired,
  runtimeId,
  sessionId,
  signal,
  receive,
  reject,
) {
  let page;
  return paired.subscribe(
    "agentSession.subscribe",
    {
      sessionId,
      capabilities: {
        textAppend: 1,
        // The browser only holds this subscription while its chat is shown.
        liveTextViewer: { id: randomUUID(), shown: true, seq: 1 },
      },
    },
    runtimeId,
    signal,
    (frame) => {
      try {
        if (!frame || frame.type === "end") throw Error("Orca stream ended");
        if (frame.sessionId !== sessionId) return;
        const next = mergeJournalFrame(page, frame);
        if (next && next !== page) {
          page = next;
          receive(page);
        }
      } catch (error) {
        reject(error);
      }
    },
    reject,
  );
}
