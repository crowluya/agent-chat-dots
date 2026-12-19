import { randomUUID } from "node:crypto";
import {
  goalRevision,
  normalizeGoalChange,
  REQUEST_ID,
} from "./providers/orca/chat.mjs";
import {
  goalTurns,
  goalUncertain,
  goalUnsupported,
  noGoal,
} from "./providers/orca/group-bridge.mjs";
import { OrcaError } from "./providers/orca/transport.mjs";

const now = () => new Date().toISOString();
const goalSource = (requestId) => `orca-goal-set:${requestId}`;
const streamKey = (room, botId) => JSON.stringify([room, botId]);
const noAccess = () =>
  new OrcaError("该群的 Orca 目标不可访问", 403, "orca_group_forbidden");
const conflict = (message) => new OrcaError(message, 409, "orca_goal_conflict");
export const isGoalEntry = (entry) =>
  ["orca_goal", "orca_goal_reply"].includes(entry.message_kind);

// The room pump owns reconciliation and archival. The binding records only
// the part of the native journal during which the goal owns the Bot lane.
export class OrcaGroupGoals {
  constructor(room) {
    this.room = room;
    this.db = room.db;
    this.bridge = room.orcaGroups;
  }

  bindings(k) {
    return this.db
      .prepare(
        "SELECT * FROM orca_group_bindings WHERE room=? AND goal_state IS NOT NULL",
      )
      .all(k);
  }

  save(binding, goal, notify = true) {
    this.db
      .prepare(
        "UPDATE orca_group_bindings SET goal_state=? WHERE room=? AND bot_id=?",
      )
      .run(goal ? JSON.stringify(goal) : null, binding.room, binding.bot_id);
    if (notify) this.room.changed(binding.room);
  }

  current(k, botId) {
    const binding = this.room.orcaBinding(k, { orca_bot_id: botId });
    return binding?.goal_state ? JSON.parse(binding.goal_state) : null;
  }

  assertOrdinary(k, botId) {
    if (this.current(k, botId)?.run_open)
      throw conflict(
        "此 Bot 的目标尚在执行，请先暂停目标并等待当前轮结束，或停止目标。",
      );
  }

  assertAccess(group, auth, botId) {
    if (
      group.status === "archived" ||
      !this.bridge?.enabled(group.id) ||
      !this.room.orcaMember(group, `orca:bot:${botId}`)
    )
      throw noAccess();
    this.bridge.grant(auth, botId);
  }

  visible(k, group, auth, botId) {
    try {
      this.assertAccess(group, auth, botId);
      return true;
    } catch (error) {
      if (error.status !== 403) throw error;
      this.room.closeOrcaStream(streamKey(k, botId));
      return false;
    }
  }

  views(k, group, auth) {
    return this.bindings(k).flatMap((binding) => {
      if (!this.visible(k, group, auth, binding.bot_id)) return [];
      const goal = JSON.parse(binding.goal_state);
      if (goal.pending) return [];
      const {
        objective,
        status,
        live_turn_id,
        live_preview,
        updated_at,
        request_id,
        run_open,
        cleared,
      } = goal;
      return [
        {
          agent_id: `orca:bot:${binding.bot_id}`,
          bot_name: goal.bot_name,
          objective,
          status,
          live_turn_id,
          live_preview,
          updated_at,
          request_id,
          running: run_open,
          cleared,
        },
      ];
    });
  }

  async handle(k, auth, group, agentId, method, input) {
    const member = this.room.orcaMember(group, agentId);
    if (!member) {
      if (group.agent_ids.includes(agentId)) {
        if (method === "GET") return noGoal;
        throw goalUnsupported();
      }
      throw noAccess();
    }
    this.assertAccess(group, auth, member.native_id);
    const change =
      method === "POST"
        ? input.change?.kind === "stop"
          ? { kind: "stop" }
          : normalizeGoalChange(input.change)
        : null;
    if (
      change &&
      (typeof input.requestId !== "string" || !REQUEST_ID.test(input.requestId))
    )
      throw new OrcaError("请求标识无效", 400, "orca_invalid");
    const dispatch = change?.kind === "set" || change?.status === "active";
    const bot = await this.bridge.authorize(auth, member.native_id);
    if (bot.agent !== "codex") {
      if (!change) return noGoal;
      throw goalUnsupported();
    }
    if (dispatch) await this.bridge.authorize(auth, bot.id, { dispatch: true });
    let binding = this.room.orcaBinding(k, { orca_bot_id: bot.id });
    if (!change) {
      this.room.wake(k);
      return this.bridge.readGoal(bot, binding);
    }
    const room = this.room.room(k);
    if (!room.issue_id || room.restoring || room.migration)
      throw conflict("群记录正在恢复或初始化，请稍后继续。");
    const { requestId } = input;
    const existing =
      change.kind === "set" &&
      this.db
        .prepare("SELECT id FROM entries WHERE room=? AND source=?")
        .get(k, goalSource(requestId));
    if (existing) {
      const entry = this.room.entry(existing.id);
      if (entry.orca_bot_id !== bot.id || entry.content !== change.objective)
        throw conflict("同一个请求标识不能设置不同目标。");
      if (!entry.goal_pending) return { accepted: true };
    }
    if (
      dispatch &&
      this.room
        .turns(k)
        .some(
          (turn) =>
            turn.agent_id === agentId &&
            !["completed", "failed", "cancelled"].includes(turn.state),
        )
    )
      throw conflict("此 Bot 还有未完成的普通消息，请等待回复或停止该轮。");
    if (change.kind === "set" && !binding?.native_session_id)
      binding = await this.bridge.ensureGroupBinding(this.db, k, group, bot);
    if (!binding?.native_session_id) throw conflict("此 Bot 还没有会话目标。");
    const native = await this.bridge.readGoal(bot, binding);
    if (!native.supported) throw goalUnsupported();
    let goal = this.current(k, bot.id);
    if (goal?.run_open)
      goal = await this.reconcile(binding, group, auth, bot, native);
    const stopping = goal?.run_open && ["stop", "clear"].includes(change.kind);
    const journal = stopping
      ? await this.bridge.readGoalTurns(binding, goal.floor_seq)
      : null;
    const page =
      journal?.tail ?? (await this.bridge.history(binding, undefined, 10));
    this.assertAccess(group, auth, bot.id);
    if (change.kind === "set") {
      if (existing && !goal?.pending) return { accepted: true };
      if (existing && goal.request_id !== requestId) throw goalUncertain();
      if (
        !existing &&
        (goal?.run_open || native.goal?.status === "active" || page.working)
      )
        throw conflict("请先暂停或停止当前目标，并等待当前轮结束。");
      await this.setGoal(
        binding,
        bot,
        agentId,
        goal,
        page,
        requestId,
        change,
        Boolean(existing),
      );
      return { accepted: true };
    }
    if (goal?.pending) throw goalUncertain();
    if (!goal) throw conflict("此 Bot 还没有会话目标。");
    if (change.status === "active" && !goal.run_open) {
      // A paused goal can share its session with ordinary turns. A fresh floor
      // on resume excludes every turn dispatched in that interval.
      if (page.working)
        throw conflict("此 Bot 还有未完成的普通消息，请等待回复或停止该轮。");
      goal = {
        ...goal,
        floor_seq: page.items.at(-1)?.sequence ?? 0,
        epoch: page.epoch,
        run_open: true,
      };
      const previous = this.current(k, bot.id);
      this.save(binding, goal);
      try {
        await this.bridge.changeGoal(binding, requestId, page.fence, change);
      } catch (error) {
        if (error.outcome === "not_submitted") this.save(binding, previous);
        throw error;
      }
      this.save(binding, { ...goal, status: "active", updated_at: now() });
      return { accepted: true };
    }
    if (change.kind === "clear" || change.kind === "stop") {
      this.room.closeOrcaStream(streamKey(k, bot.id));
      const running =
        page.epoch === goal.epoch &&
        journal?.turns.findLast(
          (turn) =>
            turn.state === "running" &&
            turn.turnId === page.latestTurn?.turn?.turnId,
        );
      if (running) {
        const cancelId =
          change.kind === "clear"
            ? `${Date.now()}-${randomUUID().replaceAll("-", "")}`
            : requestId;
        await this.bridge.cancelGoalTurn(
          binding,
          cancelId,
          page.fence,
          running.turnId,
        );
      }
      if (change.kind === "clear") {
        const latest = running
          ? await this.bridge.history(binding, undefined, 10)
          : page;
        await this.bridge.changeGoal(binding, requestId, latest.fence, change);
      } else if (!running && native.goal?.status === "active") {
        await this.bridge.changeGoal(binding, requestId, page.fence, {
          kind: "status",
          status: "paused",
        });
      }
      this.save(
        binding,
        change.kind === "clear" && !goal.run_open
          ? null
          : {
              ...goal,
              ...(change.kind === "clear"
                ? { cleared: true }
                : { status: "paused" }),
              stopping_turn_id: running?.turnId,
              live_turn_id: undefined,
              live_preview: undefined,
              updated_at: now(),
            },
      );
    } else {
      await this.bridge.changeGoal(binding, requestId, page.fence, change);
      this.save(binding, { ...goal, status: change.status, updated_at: now() });
    }
    return { accepted: true };
  }

  async setGoal(
    binding,
    bot,
    agentId,
    previous,
    page,
    requestId,
    change,
    retry,
  ) {
    const k = binding.room;
    let goal = previous;
    if (!retry) {
      const entryId = randomUUID();
      goal = {
        request_id: requestId,
        objective: change.objective,
        status: "active",
        floor_seq: page.items.at(-1)?.sequence ?? 0,
        epoch: page.epoch,
        fence: page.fence,
        runtime_id: bot.runtimeId,
        user_entry_id: entryId,
        topic_id: entryId,
        bot_name: bot.name,
        pending: true,
        run_open: true,
        updated_at: now(),
      };
      this.db.exec("BEGIN");
      try {
        this.room.insert(k, goalSource(requestId), {
          id: entryId,
          role: "user",
          speaker: "用户",
          content: change.objective,
          agent_id: agentId,
          member_source: "orca",
          orca_bot_id: bot.id,
          orca_session_id: binding.native_session_id,
          topic_id: entryId,
          message_kind: "orca_goal",
          goal_pending: true,
          local_only: true,
          created_at: now(),
        });
        this.save(binding, goal);
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    }
    try {
      await this.bridge.changeGoal(binding, requestId, goal.fence, change);
    } catch (error) {
      if (error.outcome !== "not_submitted" || retry) throw goalUncertain();
      this.db.exec("BEGIN");
      this.db
        .prepare("DELETE FROM entries WHERE id=? AND room=?")
        .run(goal.user_entry_id, k);
      this.save(binding, previous);
      this.db.exec("COMMIT");
      throw error;
    }
    this.confirm(binding, goal);
  }

  confirm(binding, goal) {
    const entry = this.room.entry(goal.user_entry_id);
    delete entry.local_only;
    delete entry.goal_pending;
    this.room.saveEntry(entry);
    goal.pending = false;
    this.save(binding, goal);
  }

  async reconcile(binding, group, auth, bot, native) {
    const goal = this.current(binding.room, bot.id);
    if (!goal?.run_open) return goal;
    const { tail, items, turns } = await this.bridge.readGoalTurns(
      binding,
      goal.floor_seq,
    );
    if (tail.epoch !== goal.epoch) throw goalUncertain();
    this.assertAccess(group, auth, bot.id);
    if (goal.pending) {
      const marker = `orca:${encodeURIComponent(`thread-goal:${goal.request_id}`)}`;
      if (
        !items.some(
          (item) => item.itemId === marker && item.body?.sentAs === "goal",
        )
      )
        return goal;
      this.confirm(binding, goal);
    }
    const before = JSON.stringify(goal);
    let lastSeq = 0;
    for (const turn of turns) {
      if (!["completed", "interrupted"].includes(turn.state)) break;
      goal.floor_seq = turn.sequence;
      if (turn.state !== "completed" || !turn.text.trim()) continue;
      const id = this.room.insert(
        binding.room,
        `orca-goal-reply:${binding.native_session_id}:${turn.turnId}`,
        {
          role: "assistant",
          speaker: bot.name,
          content: turn.text,
          agent_id: `orca:bot:${bot.id}`,
          member_source: "orca",
          orca_bot_id: bot.id,
          orca_session_id: binding.native_session_id,
          orca_execution_id: turn.turnId,
          parent_entry: goal.user_entry_id,
          topic_id: goal.topic_id,
          message_kind: "orca_goal_reply",
          created_at: now(),
        },
      );
      lastSeq = this.room.entry(id).seq;
    }
    if (lastSeq)
      this.db
        .prepare(
          "UPDATE orca_group_bindings SET last_seq=MAX(last_seq,?) WHERE room=? AND bot_id=?",
        )
        .run(lastSeq, binding.room, bot.id);
    if (native.goal) goal.status = native.goal.status;
    if (
      !turns.some(
        (turn) =>
          turn.turnId === goal.stopping_turn_id && turn.state === "running",
      )
    )
      delete goal.stopping_turn_id;
    const active = turns.findLast(
      (turn) =>
        turn.state === "running" && turn.turnId !== goal.stopping_turn_id,
    );
    goal.live_turn_id = active?.turnId;
    goal.live_preview = active?.text;
    if (!tail.working && native.goal?.status !== "active") {
      goal.run_open = false;
      this.room.closeOrcaStream(streamKey(binding.room, bot.id));
      if (!native.goal) {
        this.save(binding, null);
        return null;
      }
    }
    if (before !== JSON.stringify(goal))
      this.save(binding, { ...goal, updated_at: now() });
    return goal;
  }

  async pump(k, group, auth) {
    for (const binding of this.bindings(k)) {
      if (!this.visible(k, group, auth, binding.bot_id)) continue;
      if (!JSON.parse(binding.goal_state).run_open) continue;
      try {
        const bot = await this.bridge.authorize(auth, binding.bot_id);
        const native = await this.bridge.readGoal(bot, binding);
        const goal = await this.reconcile(binding, group, auth, bot, native);
        if (
          goal?.run_open &&
          !goal.pending &&
          !goal.stopping_turn_id &&
          !goal.cleared
        )
          this.watch(binding, auth, bot, goal);
      } catch (error) {
        this.room.closeOrcaStream(streamKey(k, binding.bot_id));
        if (error.status === 401) throw error;
        if (error.status !== 403)
          this.room.saveRoom(k, { ...this.room.room(k), error: error.message });
      }
    }
  }

  watch(binding, auth, bot, goal) {
    const k = binding.room,
      key = streamKey(k, bot.id);
    if (this.room.orcaStreams.get(key)?.runtimeId === bot.runtimeId) return;
    this.room.closeOrcaStream(key);
    const controller = new AbortController();
    const subscription = { controller, room: k, runtimeId: bot.runtimeId };
    this.room.orcaStreams.set(key, subscription);
    let last = 0,
      journalState,
      updateId = 0;
    const update = async (page) => {
      if (controller.signal.aborted || page.epoch !== goal.epoch) return;
      const revision = `${goalRevision(page)}:${page.latestTurn?.turn?.turnId}:${page.latestTurn?.turn?.state}:${page.working}`;
      const changed = journalState !== revision;
      if (!changed && Date.now() - last < 80) return;
      journalState = revision;
      const id = ++updateId;
      const group = await this.room.group(k);
      if (
        controller.signal.aborted ||
        id !== updateId ||
        !this.visible(k, group, auth, bot.id)
      )
        return;
      const current = this.current(k, bot.id);
      if (
        !current?.run_open ||
        current.request_id !== goal.request_id ||
        current.cleared ||
        current.stopping_turn_id
      )
        return;
      const turn = goalTurns(page.items, current.floor_seq).findLast(
        (item) => item.state === "running",
      );
      if (
        turn &&
        (turn.turnId !== current.live_turn_id ||
          turn.text !== current.live_preview)
      ) {
        last = Date.now();
        this.save(
          binding,
          { ...current, live_turn_id: turn.turnId, live_preview: turn.text },
          false,
        );
        this.room.onTurnStream(auth.user, auth.workspace, {
          group_id: group.id,
          agent_id: `orca:bot:${bot.id}`,
          turn_id: turn.turnId,
          request_id: current.request_id,
          text: turn.text,
          goal: true,
        });
      }
      if (changed || !page.working) this.room.wake(k);
    };
    try {
      subscription.close = this.bridge.subscribeTurn(
        bot,
        binding,
        controller.signal,
        (page) => void update(page).catch(() => this.room.closeOrcaStream(key)),
        () => this.room.closeOrcaStream(key),
      );
    } catch {
      this.room.closeOrcaStream(key);
    }
  }
}
