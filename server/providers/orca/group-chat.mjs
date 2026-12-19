import { botIdentity } from "./bot-profile.mjs";
import { OrcaError } from "./transport.mjs";
import { isOrcaGroupExecutionTitle } from "./group-execution-title.mjs";
import { filesForText, historyImageFiles } from "./attachments.mjs";
import {
  listenJournal,
  mergeJournalItems,
  mergeSubmissions,
  messageText,
  turnLifecycle,
} from "./journal-stream.mjs";

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const denied = () =>
  new OrcaError("无权访问此 Orca 群聊。", 403, "orca_group_forbidden");
const invalid = () =>
  new OrcaError("请检查 Orca 群聊的输入。", 400, "orca_group_invalid");
const unclear = () =>
  new OrcaError(
    "Orca 群聊创建结果不明，请到 Orca 核对。",
    409,
    "orca_group_pending",
    "uncertain",
  );

function rosterAllowed(group, grant) {
  return (
    group?.hostId === "local" &&
    !group.remoteMembers?.length &&
    Array.isArray(group.members) &&
    group.members.length > 0 &&
    group.members.every((member) => grant.botIds.has(member.botId))
  );
}

export function resolveOperationClientId(page, operationId) {
  if (!operationId || !Array.isArray(page?.submissions)) return operationId;
  let fallback;
  for (const sub of page.submissions) {
    if (
      sub?.queuedMessageId === operationId &&
      typeof sub.clientMessageId === "string" &&
      sub.clientMessageId
    ) {
      if (sub.dispatchState === "accepted") return sub.clientMessageId;
      fallback = sub.clientMessageId;
    }
  }
  return fallback || operationId;
}

function turnRow(page, clientId) {
  return page?.items?.find(
    (item) => turnLifecycle(item)?.userItemId === "orca:" + clientId,
  );
}

function message(id, role, author, text) {
  return { id, role, author, text };
}

export function groupSnapshot(
  room,
  members,
  pages,
  grant,
  lookup = () => undefined,
  canAttach = false,
  observe,
) {
  const rows = [];
  const used = new Set();
  const running = new Set();
  const thinking = [];
  let needsAttention = false;
  for (const post of room.messages) {
    const firstRow = rows.length;
    const { text: postText, files } = filesForText(post.text || "", lookup);
    for (const image of post.images || []) {
      const file = lookup(image.path, canAttach);
      if (file && !files.some((item) => item.id === file.id)) files.push(file);
    }
    if ((postText || files.length) && !used.has(post.id)) {
      used.add(post.id);
      rows.push({
        ...message(
          post.id,
          post.author.kind === "owner" ? "user" : "assistant",
          post.author.name || "",
          postText,
        ),
        ...(post.author.kind === "bot" && { botId: post.author.id }),
        ...(files.length && { files }),
      });
    }
    for (const turn of post.turns || []) {
      if (!grant.botIds.has(turn.botId)) continue;
      const page = pages.get(turn.sessionId);
      const clientId = resolveOperationClientId(page, turn.operationId);
      const userItemId = "orca:" + clientId;
      const liveTurn = page?.latestTurn;
      const live = liveTurn?.turn?.userItemId === userItemId;
      const active = live && liveTurn.turn.state === "running";
      const waitingForInput = live && page.actionablePromptIds?.length > 0;
      if (active) running.add(turn.botId);
      if (waitingForInput) needsAttention = true;
      const row = turnRow(page, clientId);
      const target = row?.itemId || (live ? liveTurn.itemId : undefined);
      const items = turn.frozenItems?.length
        ? turn.frozenItems
        : target
          ? (page?.items || []).filter(
              (item) => item.turnScope?.turnItemId === target,
            )
          : [];
      // Keep the same first bubble when a native reply summary becomes a journal row.
      const firstKey = post.id + ":turn:" + (turn.operationId || turn.botId);
      let shown = false;
      for (const item of items) {
        if (item.body?.role !== "assistant") continue;
        const { text, files: references } = filesForText(
          messageText(item),
          lookup,
        );
        const files = historyImageFiles(item.body, lookup, references);
        const key = shown ? post.id + ":item:" + item.itemId : firstKey;
        if ((!text && !files.length) || used.has(key)) continue;
        shown = true;
        used.add(key);
        rows.push({
          ...message(key, "assistant", turn.botName || "", text),
          botId: turn.botId,
          ...(files.length && { files }),
          ...(active && !turn.frozenItems?.length && { streaming: true }),
        });
      }
      const text =
        turn.answer || turn.reply || (turn.error ? "Orca Bot 执行失败。" : "");
      if (text && !shown && !used.has(firstKey)) {
        used.add(firstKey);
        rows.push({
          ...message(firstKey, "assistant", turn.botName || "", text),
          botId: turn.botId,
        });
      }
      if (
        active &&
        !waitingForInput &&
        !shown &&
        !text &&
        !turn.frozenItems?.length
      ) {
        thinking.push({
          id: firstKey,
          author: turn.botName || "",
          botId: turn.botId,
        });
      }
    }
    if (observe) {
      for (const row of rows.slice(firstRow)) {
        if (row.role === "assistant") observe(row.id, post.sequence);
      }
    }
  }
  return {
    title: room.group.name,
    ...(thinking.length && { thinking }),
    members: members.map((member) =>
      running.has(member.id) ? { ...member, working: true } : member,
    ),
    replyMode: room.group.replyMode,
    revision: room.group.revision,
    messages: rows,
    before:
      room.hasEarlier && room.messages.length
        ? String(room.messages[0].sequence)
        : undefined,
    working: running.size > 0,
    needsAttention,
    ...(canAttach && { canAttach }),
  };
}

export class OrcaGroups {
  constructor(paired, state, groupAlias) {
    this.paired = paired;
    this.state = state;
    this.groupAlias = groupAlias;
  }

  async botRecords(grant, runtimeId) {
    if (!grant.botIds.size) return [];
    const data = await this.paired.call("bots.list", undefined, runtimeId);
    return (
      data.botsEnabled && Array.isArray(data.bots) ? data.bots : []
    ).filter((bot) => grant.botIds.has(bot.id));
  }

  async directory(grant, runtimeId) {
    return (await this.botRecords(grant, runtimeId)).map(botIdentity);
  }

  async list(grant, scope, runtimeId) {
    if (!grant.botIds.size) return [];
    const registered = this.state()
      .prepare(
        "SELECT native_id FROM orca_groups WHERE scope = ? AND native_id IS NOT NULL",
      )
      .all(scope);
    const allowed = new Set([
      ...grant.groupIds,
      ...registered.map((row) => row.native_id),
    ]);
    if (!allowed.size) return [];
    const data = await this.paired.call(
      "bots.groups.list",
      undefined,
      runtimeId,
    );
    return data.groups.filter(
      (group) =>
        allowed.has(group.id) &&
        !isOrcaGroupExecutionTitle(group.name) &&
        rosterAllowed(group, grant),
    );
  }

  async create(grant, scope, runtimeId, input, assertCurrent) {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    const botIds = input.botIds;
    if (
      !UUID.test(input.messageId || "") ||
      !name ||
      name.length > 80 ||
      !Array.isArray(botIds) ||
      botIds.length < 2 ||
      botIds.length > 32 ||
      new Set(botIds).size !== botIds.length ||
      !botIds.every((id) => grant.botIds.has(id))
    )
      throw invalid();
    const directory = await this.directory(grant, runtimeId);
    if (!botIds.every((id) => directory.some((bot) => bot.id === id)))
      throw denied();
    assertCurrent();
    const db = this.state();
    const payload = JSON.stringify([name, [...botIds].sort()]);
    const claim = db
      .prepare(
        "INSERT OR IGNORE INTO orca_groups (scope, request_id, payload) VALUES (?, ?, ?)",
      )
      .run(scope, input.messageId, payload);
    if (!claim.changes) {
      const previous = db
        .prepare("SELECT * FROM orca_groups WHERE scope = ? AND request_id = ?")
        .get(scope, input.messageId);
      if (previous.payload !== payload) throw invalid();
      if (!previous.native_id) throw unclear();
      return { kind: "group", id: this.groupAlias(previous.native_id) };
    }
    let result;
    try {
      result = await this.paired.call(
        "bots.groups.create",
        { name, botIds },
        runtimeId,
        { mutation: true, timeout: 25000 },
      );
    } catch (error) {
      if (error.outcome === "not_submitted")
        db.prepare(
          "DELETE FROM orca_groups WHERE scope = ? AND request_id = ?",
        ).run(scope, input.messageId);
      throw error;
    }
    if (!result?.group?.id || !rosterAllowed(result.group, grant))
      throw unclear();
    db.prepare(
      "UPDATE orca_groups SET native_id = ? WHERE scope = ? AND request_id = ?",
    ).run(result.group.id, scope, input.messageId);
    return { kind: "group", id: this.groupAlias(result.group.id) };
  }

  async read(groupId, grant, runtimeId, before) {
    if (before && (!/^\d{1,15}$/.test(before) || Number(before) < 1))
      throw invalid();
    const room = await this.paired.call(
      "bots.groups.read",
      { groupId, ...(before && { beforeSequence: Number(before) }) },
      runtimeId,
    );
    if (
      room.group?.id !== groupId ||
      isOrcaGroupExecutionTitle(room.group.name) ||
      !rosterAllowed(room.group, grant)
    )
      throw denied();
    return room;
  }

  async members(room, grant, runtimeId) {
    const directory = new Map(
      (await this.directory(grant, runtimeId)).map((bot) => [bot.id, bot]),
    );
    return room.group.members.flatMap(({ botId }) =>
      directory.has(botId) ? [directory.get(botId)] : [],
    );
  }

  async view(
    room,
    grant,
    runtimeId,
    lookup,
    canAttach,
    knownMembers,
    { observe, maxOlderPages = 5 } = {},
  ) {
    const members =
      knownMembers ?? (await this.members(room, grant, runtimeId));
    const sessions = new Map();
    for (const post of room.messages) {
      for (const turn of post.turns || []) {
        if (
          !grant.botIds.has(turn.botId) ||
          !/^bot-group-member-[a-z0-9-]+$/i.test(turn.sessionId) ||
          turn.frozenItems?.length
        )
          continue;
        const pending = sessions.get(turn.sessionId) || new Set();
        pending.add(turn.operationId);
        sessions.set(turn.sessionId, pending);
      }
    }
    const pages = new Map(
      await Promise.all(
        [...sessions].map(async ([sessionId, pending]) => {
          const get = async (cursor) => {
            const result = await this.paired.call(
              "agentSession.history",
              {
                sessionId,
                direction: cursor ? "before" : "tail",
                limit: 160,
                ...(cursor && { cursor }),
              },
              runtimeId,
            );
            if (result?.ok !== true || result.page?.sessionId !== sessionId)
              throw Error("Orca member history unavailable");
            return result.page;
          };
          let head;
          let items = [];
          let submissions = [];
          try {
            head = await get();
            let page = head;
            items = [...(head.items || [])];
            submissions = mergeSubmissions([], head.submissions);
            const markResolved = () => {
              const queuedByClient = new Map();
              for (const sub of submissions) {
                if (sub.clientMessageId && sub.queuedMessageId)
                  queuedByClient.set(sub.clientMessageId, sub.queuedMessageId);
              }
              const resolveUserItemId = (id) => {
                if (!id?.startsWith("orca:")) return;
                const clientId = id.slice(5);
                pending.delete(clientId);
                const queuedId = queuedByClient.get(clientId);
                if (queuedId) pending.delete(queuedId);
              };
              resolveUserItemId(head?.latestTurn?.turn?.userItemId);
              for (const item of items) {
                resolveUserItemId(turnLifecycle(item)?.userItemId);
              }
            };
            markResolved();
            for (
              let reads = 0;
              pending.size &&
              page.hasOlder &&
              page.window?.nextCursor &&
              reads < maxOlderPages;
              reads++
            ) {
              page = await get(page.window.nextCursor);
              items = mergeJournalItems(page.items, items, 960).items;
              submissions = mergeSubmissions(page.submissions, submissions);
              markResolved();
            }
            return [sessionId, { ...head, items, submissions }];
          } catch {
            return [
              sessionId,
              head ? { ...head, items, submissions } : undefined,
            ];
          }
        }),
      ),
    );
    return {
      snapshot: groupSnapshot(room, members, pages, grant, lookup, canAttach, observe),
      members,
      pages,
    };
  }

  async mutate(
    group,
    grant,
    runtimeId,
    action,
    input,
    assertCurrent,
    images = [],
  ) {
    const groupId = group.id;
    let result;
    if (action === "send") {
      if (
        !UUID.test(input.messageId || "") ||
        !Number.isSafeInteger(input.revision) ||
        typeof input.text !== "string" ||
        (!input.text.trim() && !images.length) ||
        Buffer.byteLength(input.text) > 32000
      )
        throw invalid();
      assertCurrent();
      result = await this.paired.call(
        "bots.groups.send",
        {
          groupId,
          revision: input.revision,
          messageId: input.messageId,
          text: input.text,
          ...(images.length && { images }),
        },
        runtimeId,
        { mutation: true, timeout: 25000 },
      );
    } else if (action === "members") {
      const { botIds, replyMode } = input;
      const name =
        typeof input.name === "string" ? input.name.trim() : undefined;
      if (
        !Number.isSafeInteger(input.revision) ||
        !Array.isArray(botIds) ||
        botIds.length < 1 ||
        (input.name !== undefined &&
          (!name || name.length > 80 || /\p{Cc}/u.test(name))) ||
        (replyMode !== undefined &&
          (!replyMode ||
            !["all", "mentions", "bot"].includes(replyMode.kind) ||
            (replyMode.kind === "bot" && !botIds.includes(replyMode.botId)))) ||
        botIds.length > 32 ||
        new Set(botIds).size !== botIds.length ||
        !botIds.every((id) => grant.botIds.has(id))
      )
        throw invalid();
      const directory = await this.directory(grant, runtimeId);
      if (!botIds.every((id) => directory.some((bot) => bot.id === id)))
        throw denied();
      assertCurrent();
      result = await this.paired.call(
        "bots.groups.update",
        {
          groupId,
          revision: input.revision,
          botIds,
          ...(name && { name }),
          ...(replyMode && {
            replyMode:
              replyMode.kind === "bot"
                ? { kind: "bot", botId: replyMode.botId }
                : { kind: replyMode.kind },
          }),
        },
        runtimeId,
        { mutation: true, timeout: 25000 },
      );
      return { accepted: rosterAllowed(result?.group, grant) };
    } else {
      assertCurrent();
      const results = await Promise.allSettled(
        group.members.map(({ botId }) =>
          this.paired.call("bots.groups.stop", { groupId, botId }, runtimeId, {
            mutation: true,
            timeout: 25000,
          }),
        ),
      );
      const failed = results.find((entry) => entry.status === "rejected");
      if (failed)
        throw new OrcaError(
          "部分 Orca 停止请求结果不明，请刷新确认。",
          503,
          "orca_stop_partial",
          "uncertain",
        );
      return {
        accepted: results.some((entry) =>
          entry.value.results?.some((result) => result.ok === true),
        ),
      };
    }
    return { accepted: !!result?.message };
  }

  async listen(
    group,
    grant,
    runtimeId,
    signal,
    emit,
    reject,
    lookup,
    canAttach,
  ) {
    let room = await this.read(group.id, grant, runtimeId);
    let members = await this.members(room, grant, runtimeId);
    const pages = new Map();
    let partial = true;
    if (signal.aborted) return;
    const streams = new Map();
    const archives = new Map();
    const submissionChecks = new Map();
    let refreshing = false;
    let dirty = false;

    const currentMembers = () =>
      new Set(room.group.members.map((member) => member.sessionId));
    const unresolvedOps = (sessionId, page) => {
      const missing = [];
      for (const post of room.messages) {
        for (const turn of post.turns || []) {
          if (
            turn.sessionId !== sessionId ||
            !grant.botIds.has(turn.botId) ||
            turn.frozenItems?.length ||
            !turn.operationId
          )
            continue;
          const clientId = resolveOperationClientId(page, turn.operationId);
          const userItemId = "orca:" + clientId;
          const matched =
            page?.latestTurn?.turn?.userItemId === userItemId ||
            !!turnRow(page, clientId);
          if (!matched && clientId === turn.operationId) {
            missing.push(turn.operationId);
          }
        }
      }
      return missing;
    };
    const maybeSyncSubmissions = (sessionId) => {
      if (signal.aborted) return;
      const page = pages.get(sessionId);
      const missing = unresolvedOps(sessionId, page);
      if (!missing.length) return;
      const token =
        missing.join(",") +
        "@" +
        (page?.liveCursor?.sequence ?? page?.items?.length ?? 0) +
        ":" +
        (page?.latestTurn?.turn?.userItemId || "");
      const state = submissionChecks.get(sessionId) || {
        inFlight: false,
        lastToken: "",
        rerun: false,
      };
      if (state.lastToken === token) return;
      state.lastToken = token;
      submissionChecks.set(sessionId, state);
      if (state.inFlight) {
        state.rerun = true;
        return;
      }
      state.inFlight = true;
      void (async () => {
        try {
          do {
            state.rerun = false;
            const result = await this.paired.call(
              "agentSession.history",
              { sessionId, direction: "tail", limit: 160 },
              runtimeId,
              { signal },
            );
            if (
              signal.aborted ||
              result?.ok !== true ||
              result.page?.sessionId !== sessionId
            )
              break;
            const fetched = result.page;
            const current = pages.get(sessionId);
            const archive = archives.get(sessionId);
            if (archive && archive.epoch === fetched.epoch) {
              archive.submissions = mergeSubmissions(
                archive.submissions,
                fetched.submissions,
              );
            }
            if (!current || current.epoch !== fetched.epoch) {
              pages.set(sessionId, fetched);
            } else {
              const merged = mergeJournalItems(
                fetched.items,
                current.items,
                640,
              );
              pages.set(sessionId, {
                ...current,
                items: merged.items,
                submissions: mergeSubmissions(
                  mergeSubmissions(archive?.submissions, fetched.submissions),
                  current.submissions,
                ),
              });
            }
            publish(false);
          } while (state.rerun && !signal.aborted);
        } catch {
          // Non-fatal: live stream remains active and retries on next update.
        } finally {
          state.inFlight = false;
        }
      })();
    };
    const publish = (checkSubmissions = true) => {
      emit({
        ...groupSnapshot(room, members, pages, grant, lookup, canAttach),
        ...(partial && { partial: true }),
      });
      if (checkSubmissions)
        for (const id of currentMembers()) maybeSyncSubmissions(id);
    };
    const sync = () => {
      const authorized = currentMembers();
      for (const [id, close] of streams) {
        if (authorized.has(id)) continue;
        close();
        streams.delete(id);
        archives.delete(id);
        submissionChecks.delete(id);
      }
      for (const id of authorized) {
        if (streams.has(id)) continue;
        const restored = pages.get(id);
        streams.set(
          id,
          listenJournal(
            this.paired,
            runtimeId,
            id,
            signal,
            (page) => {
              let archive = archives.get(id);
              if (!archive || archive.epoch !== page.epoch) {
                archive = {
                  epoch: page.epoch,
                  items:
                    restored?.epoch === page.epoch
                      ? page.items.length
                        ? restored.items.filter(
                            (item) => item.sequence < page.items[0].sequence,
                          )
                        : restored.items
                      : [],
                  submissions:
                    restored?.epoch === page.epoch
                      ? restored.submissions || []
                      : [],
                };
                archives.set(id, archive);
              }
              const merged = mergeJournalItems(archive.items, page.items, 640);
              pages.set(id, {
                ...page,
                items: merged.items,
                submissions: mergeSubmissions(
                  archive.submissions,
                  page.submissions,
                ),
              });
              publish();
            },
            reject,
          ),
        );
      }
    };
    const refresh = async () => {
      dirty = true;
      if (refreshing) return;
      refreshing = true;
      try {
        while (dirty && !signal.aborted) {
          dirty = false;
          const current = await this.read(group.id, grant, runtimeId);
          if (signal.aborted) break;
          if (current.group.revision !== room.group.revision) {
            members = await this.members(current, grant, runtimeId);
          }
          room = current;
          sync();
          publish();
        }
      } catch (error) {
        if (!signal.aborted) reject(error);
      } finally {
        refreshing = false;
      }
    };
    this.paired.subscribe(
      "runtime.clientEvents.subscribe",
      {},
      runtimeId,
      signal,
      (frame) => {
        if (
          frame.type === "ready" ||
          (frame.type === "botsChanged" && frame.kinds?.includes("groups"))
        )
          void refresh();
        else if (frame.type === "end") reject(Error("Orca group stream ended"));
      },
      reject,
    );
    sync();
    publish(false);
    const initial = await this.view(
      room,
      grant,
      runtimeId,
      lookup,
      canAttach,
      members,
    );
    if (signal.aborted) return;
    for (const [id, restored] of initial.pages) {
      if (!restored) continue;
      const live = pages.get(id);
      if (live && live.epoch !== restored.epoch) continue;
      const oldest = live?.items[0]?.sequence;
      const archive = {
        epoch: restored.epoch,
        items:
          oldest === undefined
            ? restored.items
            : restored.items.filter((item) => item.sequence < oldest),
        submissions: restored.submissions || [],
      };
      archives.set(id, archive);
      pages.set(id, {
        ...(live || restored),
        items: mergeJournalItems(restored.items, live?.items, 640).items,
        submissions: mergeSubmissions(restored.submissions, live?.submissions),
      });
    }
    partial = false;
    publish();
  }
}
