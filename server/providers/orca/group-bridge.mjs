import { OrcaError } from "./transport.mjs";
import {
  listenJournal,
  mergeJournalItems,
  mergeSubmissions,
  messageText,
  turnLifecycle,
} from "./journal-stream.mjs";
import { resolveOperationClientId } from "./group-chat.mjs";
import { orcaGroupExecutionTitle } from "./group-execution-title.mjs";
import { operation, operationResult, readThreadGoal } from "./chat.mjs";

export const ORCA_GROUP_PROMPT_BYTES = 28000;
const RECEIPT_PAGES = 5;
export const noGoal = { supported: false, goal: null };
export const goalUnsupported = () =>
  new OrcaError("当前 Orca 会话未开启目标模式。", 409, "orca_goal_unsupported");
export const goalUncertain = () =>
  new OrcaError(
    "目标操作结果待确认，请同步状态后重试。",
    503,
    "orca_goal_uncertain",
    "uncertain",
  );

export function goalTurns(items, floor) {
  const replies = new Map();
  for (const item of items) {
    const key = item.turnScope?.turnItemId;
    const text = key && item.body?.role === "assistant" && messageText(item);
    if (text) replies.set(key, [...(replies.get(key) || []), text]);
  }
  return items.flatMap((item) => {
    const turn = turnLifecycle(item);
    if (item.sequence <= floor || !turn?.turnId) return [];
    return [
      {
        ...turn,
        sequence: item.sequence,
        text: replies.get(item.itemId)?.join("\n\n") || "",
      },
    ];
  });
}
const unavailable = () =>
  new OrcaError("Orca 当前不可用，请检查运行时后重试", 503, "orca_unavailable");
const paused = () =>
  new OrcaError(
    "Orca Bot 已暂停或不可用，恢复后可手动重试",
    409,
    "groupBotUnavailable",
  );
const pendingBinding = () =>
  new OrcaError(
    "内部 Orca 群绑定待核对，请同步记录",
    409,
    "orca_group_binding_pending",
  );
const memberSession = (group, bot) => {
  const session = group?.members?.[0]?.sessionId;
  return group?.hostId === "local" &&
    !group.remoteMembers?.length &&
    group.members?.length === 1 &&
    group.members[0].botId === bot.id &&
    session?.startsWith("bot-group-member-") &&
    session !== bot.chatSessionId
    ? session
    : null;
};

export class OrcaGroupBridge {
  constructor(chat, { enabled, allowlist = "" } = {}) {
    this.chat = chat;
    this.active = enabled === true;
    this.allowlist = new Set(
      allowlist
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    );
  }

  enabled(groupId) {
    return this.active && (!this.allowlist.size || this.allowlist.has(groupId));
  }

  grant(auth, botId) {
    const grant = this.chat?.access(auth.user, auth.workspace);
    if (!grant?.botIds.has(botId))
      throw new OrcaError(
        "该 Orca Bot 已不可访问",
        403,
        "orca_group_forbidden",
      );
    return grant;
  }

  async authorize(auth, botId, { dispatch = false } = {}) {
    const grant = this.grant(auth, botId);
    if (!this.chat.paired) throw unavailable();
    const { runtimeId } = await this.chat.rpc("status.get");
    const bot = (await this.chat.groups.botRecords(grant, runtimeId)).find(
      (record) => record.id === botId,
    );
    if (!bot)
      throw new OrcaError(
        "该 Orca Bot 已不可访问",
        403,
        "orca_group_forbidden",
      );
    if (dispatch && bot.paused) throw paused();
    return { ...bot, runtimeId };
  }

  call(bot, method, params, mutation = false) {
    return this.chat.paired.call(
      `bots.groups.${method}`,
      params,
      bot.runtimeId,
      { mutation, timeout: 8000 },
    );
  }

  async ensureGroupBinding(db, room, group, bot) {
    const lookup = db.prepare(
      "SELECT * FROM orca_group_bindings WHERE room=? AND bot_id=?",
    );
    let binding = lookup.get(room, bot.id);
    const name = orcaGroupExecutionTitle(group.id, bot.id);
    if (!binding?.native_group_id) {
      const { groups } = await this.call(bot, "list");
      const matches = groups.filter((candidate) => candidate.name === name);
      if (
        matches.length > 1 ||
        (matches.length === 1 && !memberSession(matches[0], bot))
      )
        throw pendingBinding();
      let native = matches[0];
      if (!native) {
        const claim = db
          .prepare(
            "INSERT OR IGNORE INTO orca_group_bindings (room,bot_id) VALUES (?,?)",
          )
          .run(room, bot.id);
        if (!claim.changes) throw pendingBinding();
        try {
          native = (
            await this.call(bot, "create", { name, botIds: [bot.id] }, true)
          )?.group;
        } catch (error) {
          if (error.outcome === "not_submitted")
            db.prepare(
              "DELETE FROM orca_group_bindings WHERE room=? AND bot_id=? AND native_group_id IS NULL",
            ).run(room, bot.id);
          throw error;
        }
      }
      if (!native?.id || !memberSession(native, bot)) throw pendingBinding();
      db.prepare(
        `INSERT INTO orca_group_bindings (room,bot_id,native_group_id) VALUES (?,?,?)
        ON CONFLICT(room,bot_id) DO UPDATE SET native_group_id=excluded.native_group_id WHERE native_group_id IS NULL`,
      ).run(room, bot.id, native.id);
      binding = lookup.get(room, bot.id);
    }
    const { group: current } = await this.call(bot, "read", {
      groupId: binding.native_group_id,
    });
    const session = memberSession(current, bot);
    if (
      !session ||
      current.name !== name ||
      (binding.native_session_id && binding.native_session_id !== session)
    )
      throw pendingBinding();
    let configured = current;
    if (
      current.replyMode?.kind !== "bot" ||
      current.replyMode?.botId !== bot.id
    ) {
      const claim = db
        .prepare(
          `UPDATE orca_group_bindings SET route_attempted=1
        WHERE room=? AND bot_id=? AND route_attempted=0 AND native_session_id IS NULL`,
        )
        .run(room, bot.id);
      if (!claim.changes) throw pendingBinding();
      try {
        configured = (
          await this.call(
            bot,
            "update",
            {
              groupId: current.id,
              revision: current.revision,
              botIds: [bot.id],
              replyMode: { kind: "bot", botId: bot.id },
            },
            true,
          )
        )?.group;
      } catch (error) {
        if (error.outcome === "not_submitted")
          db.prepare(
            "UPDATE orca_group_bindings SET route_attempted=0 WHERE room=? AND bot_id=?",
          ).run(room, bot.id);
        throw error;
      }
    }
    if (
      memberSession(configured, bot) !== session ||
      configured.replyMode?.kind !== "bot" ||
      configured.replyMode?.botId !== bot.id
    )
      throw pendingBinding();
    db.prepare(
      `UPDATE orca_group_bindings SET native_session_id=?, revision=?, runtime_id=?
      WHERE room=? AND bot_id=?`,
    ).run(session, configured.revision, bot.runtimeId, room, bot.id);
    return lookup.get(room, bot.id);
  }

  async readTurnGroup(bot, binding, beforeSequence) {
    const room = await this.call(bot, "read", {
      groupId: binding.native_group_id,
      ...(beforeSequence && { beforeSequence }),
    });
    if (
      room.group?.id !== binding.native_group_id ||
      memberSession(room.group, bot) !== binding.native_session_id
    )
      throw pendingBinding();
    return room;
  }

  async history(binding, cursor, limit = 160) {
    const { ok, page } = await this.chat.rpc("agentSession.history", {
      sessionId: binding.native_session_id,
      direction: cursor ? "before" : "tail",
      limit,
      ...(cursor && { cursor }),
    });
    if (!ok || page?.sessionId !== binding.native_session_id)
      throw unavailable();
    return page;
  }

  async readGoal(bot, binding) {
    if (bot.agent !== "codex") return noGoal;
    if (!binding?.native_session_id) return { supported: true, goal: null };
    return readThreadGoal(
      await this.chat.rpc("agentSession.options", {
        sessionId: binding.native_session_id,
      }),
    );
  }

  async goalOperation(binding, requestId, fence, method, fields) {
    const envelope = operation(
      method,
      binding.native_session_id,
      requestId,
      fence,
      fields,
    );
    return operationResult(
      await this.chat.rpc(
        method,
        { envelope, ...fields },
        { mutation: true, timeout: 25000 },
      ),
    );
  }

  async changeGoal(binding, requestId, fence, change) {
    const reply = await this.goalOperation(
      binding,
      requestId,
      fence,
      "agentSession.threadGoal",
      { change },
    );
    if (reply.value?.change !== change.kind) throw goalUncertain();
  }

  cancelGoalTurn(binding, requestId, fence, turnId) {
    return this.goalOperation(
      binding,
      requestId,
      fence,
      "agentSession.cancel",
      { turnId },
    );
  }

  async readGoalTurns(binding, floor) {
    let cursor, tail;
    const pages = [];
    do {
      const page = await this.history(binding, cursor);
      tail ??= page;
      if (page.epoch !== tail.epoch) throw unavailable();
      pages.push(
        page.items.filter(
          (item) =>
            item.sequence > floor &&
            (turnLifecycle(item) ||
              item.body?.role === "assistant" ||
              item.body?.sentAs === "goal"),
        ),
      );
      const next = page.window?.nextCursor;
      if (!page.hasOlder || next?.sequence <= floor) break;
      if (
        !Number.isSafeInteger(next?.sequence) ||
        next.epoch !== page.epoch ||
        (cursor && next.sequence >= cursor.sequence)
      )
        throw unavailable();
      cursor = next;
    } while (true);
    const items = pages.reverse().flat();
    return { tail, items, turns: goalTurns(items, floor) };
  }

  async sendTurn(bot, binding, turn, revision) {
    if (Buffer.byteLength(turn.prompt) > ORCA_GROUP_PROMPT_BYTES)
      throw new OrcaError(
        "Orca 群消息超过 28,000 UTF-8 字节",
        400,
        "orca_group_prompt_limit",
      );
    const { message } = await this.call(
      bot,
      "send",
      {
        groupId: binding.native_group_id,
        revision,
        messageId: turn.attempt_id,
        text: turn.prompt,
      },
      true,
    );
    if (message?.id !== turn.attempt_id) return null;
    return this.postReceipt(message, bot, binding);
  }

  postReceipt(post, bot, binding) {
    const member = post.turns?.find(
      (row) =>
        row.botId === bot.id && row.sessionId === binding.native_session_id,
    );
    if (
      (member?.failure?.code ?? member?.error?.code) === "groupBotUnavailable"
    )
      throw paused();
    return member?.operationId ? { post, member } : null;
  }

  async findPost(bot, binding, turn) {
    let cursor, match;
    for (let index = 0; index < RECEIPT_PAGES; index++) {
      const { messages, hasEarlier } = await this.readTurnGroup(
        bot,
        binding,
        cursor,
      );
      for (const post of messages) {
        if (
          post.sequence <= turn.orca_post_floor ||
          !post.text?.trimEnd().endsWith("\n" + turn.reconcile_token)
        )
          continue;
        if ((match && match.id !== post.id) || post.id !== turn.attempt_id)
          return null;
        match = post;
      }
      const next = messages[0]?.sequence;
      if (!hasEarlier || next <= turn.orca_post_floor)
        return match ? this.postReceipt(match, bot, binding) : null;
      if (!Number.isSafeInteger(next) || (cursor && next >= cursor))
        return null;
      cursor = next;
    }
    return null;
  }

  snapshot(page, operationId, token) {
    const userId = "orca:" + resolveOperationClientId(page, operationId);
    const row = page.items.find(
      (item) => turnLifecycle(item)?.userItemId === userId,
    );
    const active =
      page.latestTurn?.turn?.userItemId === userId ? page.latestTurn : null;
    const id = row?.itemId || active?.itemId;
    const user = page.items.find(
      (item) => item.itemId === userId && item.body?.role === "user",
    );
    if (
      !user ||
      !messageText(user)
        .trimEnd()
        .endsWith("\n" + token)
    )
      return null;
    const text = id
      ? page.items
          .filter(
            (item) =>
              item.turnScope?.turnItemId === id &&
              item.body?.role === "assistant",
          )
          .map(messageText)
          .filter(Boolean)
          .join("\n\n")
      : "";
    const state = turnLifecycle(row)?.state || active?.turn?.state;
    return { userId, text, state, working: state === "running" };
  }

  async reconcileTurn(bot, binding, turn) {
    const receipt = await this.findPost(bot, binding, turn);
    if (!receipt) return null;
    if (
      turn.orca_operation_id &&
      turn.orca_operation_id !== receipt.member.operationId
    )
      return null;
    const operationId = receipt.member.operationId;
    let cursor, full;
    // An acknowledged turn can outgrow the receipt search window. Stop at its
    // persisted journal floor and retain only rows used to identify the reply.
    for (let index = 0; turn.orca_operation_id || index < RECEIPT_PAGES; index++) {
      const page = await this.history(binding, cursor);
      const rows = page.items.filter(
        (item) =>
          item.sequence > turn.orca_journal_floor &&
          (turnLifecycle(item) ||
            (item.body?.kind === "message" &&
              (item.body.role === "user" || item.body.role === "assistant"))),
      );
      const merged = mergeJournalItems(
        rows,
        full?.items,
        rows.length + (full?.items.length ?? 0),
      );
      full = {
        ...(full ?? page),
        items: merged.items,
        submissions: mergeSubmissions(page.submissions, full?.submissions),
      };
      const next = page.window?.nextCursor;
      if (!page.hasOlder || next?.sequence <= turn.orca_journal_floor) {
        const candidates = full.items.filter(
          (item) =>
            item.sequence > turn.orca_journal_floor &&
            item.body?.role === "user" &&
            messageText(item)
              .trimEnd()
              .endsWith("\n" + turn.reconcile_token),
        );
        const userId = "orca:" + resolveOperationClientId(full, operationId);
        if (candidates.some((item) => item.itemId !== userId)) return null;
        return {
          operationId,
          match:
            candidates.length === 1
              ? this.snapshot(full, operationId, turn.reconcile_token)
              : null,
          failure: Boolean(receipt.member.error || receipt.member.failure),
          working: full.working,
        };
      }
      if (
        !Number.isSafeInteger(next?.sequence) ||
        next.epoch !== page.epoch ||
        (cursor &&
          (next.epoch !== cursor.epoch || next.sequence >= cursor.sequence))
      )
        return null;
      cursor = next;
    }
    return null;
  }

  subscribeTurn(bot, binding, signal, receive, reject) {
    return listenJournal(
      this.chat.paired,
      bot.runtimeId,
      binding.native_session_id,
      signal,
      receive,
      reject,
    );
  }

  async stopTurn(bot, binding) {
    const { results } = await this.call(
      bot,
      "stop",
      { groupId: binding.native_group_id, botId: bot.id },
      true,
    );
    return results?.some((result) => result.ok === true);
  }
}
