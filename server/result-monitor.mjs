import { createHash, randomBytes } from "node:crypto";
import { directRoomSQL, resultRoomPattern } from "./result-feed.mjs";
import { AuthSessions } from "./auth-sessions.mjs";
import { multicaTransport } from "./providers/multica/transport.mjs";
import {
  isGroupExecutionSession,
  multicaGroupPort,
} from "./providers/multica/group-port.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const denied = () =>
  Object.assign(Error("后台读取授权不可用"), { status: 403 });

// A separate, explicitly authorized native login. Its identifier is never a
// browser cookie and its transport is used only by the read worker.
export class ResultReaders {
  constructor(file, binding, target) {
    this.store = new AuthSessions({
      file: file && file + ".results",
      binding: "result-reader:" + binding,
    });
    this.transport = multicaTransport({
      target,
      resolveSession: (input) => {
        if (!input.id) return input;
        const row = this.store.get(input.id);
        if (!row || row.generation !== input.generation) throw denied();
        return row;
      },
      commitRenewal: (input, old, token) => {
        const row = this.store.get(input.id);
        if (!row || row.generation !== input.generation || row.token !== old)
          return false;
        this.store.set(row.id, { ...row, token });
        return true;
      },
    });
  }
  has(scope) {
    return this.store.has(digest(scope));
  }
  revoke(scope) {
    const key = digest(scope);
    this.store.delete(key);
    this.transport.forgetSession(key);
  }
  async authorize(scope, email, code) {
    const [, principal, workspace] = JSON.parse(scope);
    const { user, token, authKind } = await this.transport.authenticate(
      { email, code },
      "verify-code",
    );
    if (
      user.id !== principal ||
      !(await this.transport.scopes({ token })).some((w) => w.id === workspace)
    )
      throw denied();
    const id = digest(scope);
    this.transport.forgetSession(id);
    this.store.set(id, {
      id,
      connectionId: scope,
      generation: randomBytes(16).toString("hex"),
      user,
      token,
      authKind,
      expires: Number.MAX_SAFE_INTEGER,
      connections: new Set(),
    });
  }
  async open(scope) {
    const id = digest(scope),
      row = this.store.get(id);
    if (!row) return;
    const [, user, workspace] = JSON.parse(scope);
    if (row.connectionId !== scope || row.user.id !== user) throw denied();
    const valid = () => this.store.get(id)?.generation === row.generation;
    try {
      if (
        (await this.transport.currentUser(row)).id !== user ||
        !(await this.transport.scopes(row)).some((w) => w.id === workspace)
      )
        throw denied();
    } catch (error) {
      if (valid() && [401, 403].includes(error.status)) this.revoke(scope);
      throw error;
    }
    return {
      valid,
      user,
      workspace,
      read: (path) => this.transport.read(row, path, undefined, workspace),
    };
  }
  close() {
    this.store.close();
  }
}

export function references(text) {
  if (typeof text !== "string") return [];
  const plain = text.replace(/```[\s\S]*?(?:```|$)|`[^`]*`/g, "");
  const ids = [...plain.matchAll(/mention:\/\/issue\/([a-f0-9-]{36})/gi)]
    .map((m) => m[1])
    .filter((id) => uuid.test(id));
  if (ids.length) return [...new Set(ids)];
  if (!/创建|新建|建单|工单|事项|issue|created/i.test(plain)) return [];
  return [...new Set(plain.match(/\b[A-Z][A-Z0-9]{1,12}-[1-9]\d*\b/g) || [])];
}

export class ResultMonitor {
  constructor(
    feed,
    connection,
    open,
    { hidden = () => new Set(), interval = 30000 } = {},
  ) {
    this.feed = feed;
    this.db = feed.db;
    this.open = open;
    this.connection = connection;
    this.hidden = hidden;
    this.db.exec(`CREATE TABLE IF NOT EXISTS result_checks(scope TEXT PRIMARY KEY,checked INTEGER);
 CREATE TABLE IF NOT EXISTS result_sources(scope TEXT,room TEXT,task TEXT,started INTEGER,PRIMARY KEY(scope,room,task));`);
    this.flights = new Map();
    if (interval) {
      this.timer = setInterval(() => this.tick(), interval);
      this.timer.unref();
      this.start = setTimeout(() => this.tick(), 1000);
      this.start.unref();
    }
  }
  track(scope, room, task) {
    if (!resultRoomPattern.test(room)) return;
    this.db
      .prepare("INSERT OR IGNORE INTO result_sources VALUES(?,?,?,?)")
      .run(scope, room, task, Date.now());
  }
  tick() {
    if (this.stopped) return;
    for (const { scope } of this.db
      .prepare(
        `SELECT scope FROM result_sources WHERE ${directRoomSQL}
         UNION SELECT scope FROM result_watches WHERE ${directRoomSQL}
         AND json_extract(state,'$.off') IS NOT 1`,
      )
      .all()) {
      if (JSON.parse(scope)[0] === this.connection)
        this.run(scope).catch(() => {});
    }
  }
  run(scope) {
    if (this.stopped || this.flights.has(scope)) return this.flights.get(scope);
    const job = this.poll(scope).finally(() => this.flights.delete(scope));
    this.flights.set(scope, job);
    return job;
  }
  async close() {
    this.stopped = true;
    clearInterval(this.timer);
    clearTimeout(this.start);
    await Promise.allSettled(this.flights.values());
  }
  async link(scope, auth, room, message, agent) {
    if (message.role !== "assistant" || message.automation || message.streaming)
      return;
    for (const ref of references(
      message.handoff_text || message.content || message.text,
    )) {
      if (!auth.valid() || this.stopped) return;
      try {
        await this.feed.update(scope, auth, {
          room,
          agent,
          ref,
          at: message.created_at ?? message.createdAt,
          auto: true,
          action: "bind",
        });
      } catch (e) {
        if (![400, 403, 404].includes(e.status)) throw e;
      }
    }
  }
  async source(scope, auth, source) {
    const { room, task, started } = source;
    if (room.startsWith("orca/")) {
      const snapshot = await auth.orca(room);
      for (const m of snapshot.messages)
        if (Date.parse(m.createdAt) >= started - 60000)
          await this.link(scope, auth, room, m);
      return (
        !snapshot.thinking?.length &&
        !snapshot.queued?.length &&
        snapshot.messages.some(
          (m) =>
            m.role === "assistant" &&
            !m.streaming &&
            Date.parse(m.createdAt) >= started,
        )
      );
    }
    const id = room.slice("direct/".length);
    if (!uuid.test(id) || this.hidden().has(id)) return true;
    const port = multicaGroupPort(auth.read);
    const chat = await port.session(id);
    if (
      chat?.id !== id ||
      chat.workspace_id !== auth.workspace ||
      chat.creator_id !== auth.user ||
      isGroupExecutionSession(chat)
    )
      return true;
    let cursor,
      found = false;
    do {
      const page = await port.messages(id, {
        beforeCreatedAt: cursor?.created_at,
        beforeId: cursor?.id,
      });
      for (const m of page.messages) {
        if (
          m.task_id !== task ||
          (m.chat_session_id && m.chat_session_id !== id) ||
          m.role !== "assistant"
        )
          continue;
        await this.link(scope, auth, room, m, chat.agent_id);
        found = true;
      }
      if (
        found ||
        !page.has_more ||
        !page.next_cursor ||
        page.next_cursor.id === cursor?.id ||
        Date.parse(page.next_cursor.created_at) < started - 60000
      )
        break;
      cursor = page.next_cursor;
    } while (auth.valid() && !this.stopped);
    const pending = await port.pending(id);
    return (
      pending?.task_id !== task &&
      !pending?.queued_tasks?.some((q) => q.task_id === task) &&
      (found || Date.now() - started > 120000)
    );
  }
  async poll(scope) {
    const auth = await this.open(scope);
    if (!auth || this.stopped || !auth.valid()) return;
    const sources = this.db
      .prepare(
        `SELECT * FROM result_sources WHERE scope=? AND ${directRoomSQL} ORDER BY started`,
      )
      .all(scope);
    for (const source of sources) {
      if (this.stopped || !auth.valid()) return;
      try {
        const done =
          Date.now() - source.started > 7 * 86400000 ||
          (await this.source(scope, auth, source));
        // Shutdown can interrupt binding while source() awaits an upstream
        // reply. Leave the source for replay even if the task itself is done.
        if (this.stopped || !auth.valid()) return;
        if (done)
          this.db
            .prepare(
              "DELETE FROM result_sources WHERE scope=? AND room=? AND task=?",
            )
            .run(scope, source.room, source.task);
      } catch {
        /* Keep the source until its reply is available. */
      }
    }
    if (this.stopped || !auth.valid()) return;
    const allowed = await this.feed.sync(scope, auth);
    if (auth.valid() && !this.stopped && allowed.size)
      this.db
        .prepare("INSERT OR REPLACE INTO result_checks VALUES(?,?)")
        .run(scope, Date.now());
  }
}
