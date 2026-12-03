import { setMaxListeners } from "node:events";
import { OrcaError } from "./transport.mjs";
import { orcaRoomDelta } from "./room-delta.mjs";

export async function orcaEvents(
  res,
  { chat, grant, kind, id, session, assertCurrent, recheck, delta = false, unread = false },
) {
  if (res.destroyed) return;
  const controller = new AbortController();
  const { signal } = controller;
  setMaxListeners(40, signal);
  let started = false;
  let tick;
  let heartbeat;
  let check;
  let latest;
  let previous;
  let blocked = false;
  let drainDeadline;
  let checking = false;
  let initialError;
  const close = () => {
    if (signal.aborted) return;
    controller.abort();
    clearTimeout(tick);
    clearTimeout(drainDeadline);
    clearInterval(heartbeat);
    clearInterval(check);
    session.connections.delete(close);
    if (started && !res.writableEnded) res.end();
  };
  const error = (failure) => {
    if (signal.aborted) return;
    if (!started) initialError = failure;
    close();
  };
  const write = (frame) => {
    if (signal.aborted || blocked) return;
    if (res.destroyed) return close();
    if (!res.write(frame)) {
      blocked = true;
      drainDeadline = setTimeout(close, 5000);
      res.once("drain", () => {
        clearTimeout(drainDeadline);
        blocked = false;
        flush();
      });
    }
  };
  const flush = () => {
    tick = undefined;
    if (signal.aborted || !started || !latest || blocked) return;
    try {
      assertCurrent();
      if (delta) {
        const record = previous ? orcaRoomDelta(previous, latest) : latest;
        if (!record) return;
        previous = latest;
        write(`data: ${JSON.stringify(record)}\n\n`);
        return;
      }
      const serialized = JSON.stringify(latest);
      if (serialized === previous) return;
      previous = serialized;
      write(`data: ${serialized}\n\n`);
    } catch (failure) {
      error(failure);
    }
  };
  const emit = (snapshot) => {
    if (snapshot.partial && !delta) return;
    latest = snapshot;
    if (!started) start();
    else if (!signal.aborted && !tick) tick = setTimeout(flush, 35);
  };
  const start = () => {
    if (started) return;
    if (signal.aborted) return;
    assertCurrent();
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    });
    started = true;
    write(": Orca connected\n\n");
    flush();
    if (signal.aborted) return;
    heartbeat = setInterval(() => write(": heartbeat\n\n"), 12000);
    check = setInterval(async () => {
      if (checking || signal.aborted) return;
      checking = true;
      try {
        await recheck();
        const target = unread ? undefined : await chat.target(grant, kind, id);
        assertCurrent();
        if (
          kind === "direct" &&
          latest &&
          typeof target?.archived === "boolean" &&
          latest.archived !== target.archived
        )
          emit({ ...latest, archived: target.archived });
      } catch (failure) {
        error(failure);
      } finally {
        checking = false;
      }
    }, 20000);
  };
  res.once("close", close);
  session.connections.add(close);
  try {
    if (unread) await chat.unread.listen(grant, signal, emit, error);
    else await chat.listen(grant, kind, id, signal, emit, error);
    if (initialError) throw initialError;
    start();
  } catch (failure) {
    close();
    if (failure instanceof OrcaError) throw failure;
    throw new OrcaError("Orca 实时连接暂时不可用。", 503, "orca_stream");
  }
}
