// Numeric snapshot push. Each emission is gated by fresh native task permission.
export async function metricsEvents({
  req,
  res,
  metrics,
  user,
  workspace,
  tasks,
  authorize,
  valid,
  connections,
}) {
  for (const task of tasks) await authorize(task);
  if (!valid()) throw Object.assign(Error("登录已失效"), { status: 401 });
  let closed = false,
    watching = null,
    timer;
  const pending = new Set(tasks),
    signatures = new Map();
  const allowed = new Set(tasks);
  const controller = new AbortController();
  let flushing = false,
    started = false;
  const close = () => {
    if (closed) return;
    closed = true;
    controller.abort();
    clearInterval(timer);
    watching?.();
    res.end();
    connections.delete(close);
  };
  const send = (frame) => {
    if (closed || !valid()) {
      close();
      return;
    }
    const data = `data: ${JSON.stringify(frame)}\n\n`;
    if (Buffer.byteLength(data) > 1024 * 1024 || !res.write(data)) close();
  };
  const flush = async () => {
    if (closed || flushing || !started) return;
    flushing = true;
    try {
      while (pending.size && !closed) {
        const task = pending.values().next().value;
        pending.delete(task);
        try {
          await authorize(task, controller.signal);
          if (closed || !valid()) {
            close();
            break;
          }
          const rows = await metrics.rows(user, workspace, task);
          const signature = JSON.stringify(rows);
          if (signatures.get(task) !== signature) {
            signatures.set(task, signature);
            send({ type: "metrics:snapshot", task_id: task, rows });
          }
        } catch (error) {
          if ([401, 403, 404, 410].includes(error.status))
            send({ type: "metrics:revoked", task_id: task });
          close();
        }
      }
    } finally {
      flushing = false;
    }
  };
  // Subscribe before the initial read: a change during authorization/read is
  // queued and reconciled rather than lost between snapshot and live follow.
  watching = await metrics.subscribe?.(
    user,
    workspace,
    (task) => {
      if (!allowed.has(task) || closed) return;
      pending.add(task);
      void flush();
    },
    close,
  );
  if (!valid() || res.destroyed || closed) {
    watching?.();
    close();
    return;
  }
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  if (!watching) {
    send({ type: "metrics:unsupported" });
    close();
    return;
  }
  connections.add(close);
  res.on("close", close);
  send({ type: "metrics:ready" });
  if (closed) return;
  started = true;
  timer = setInterval(() => {
    if (!valid()) {
      close();
      return;
    }
    // Revalidate idle permissions too; heartbeats keep proxies from buffering.
    send({ type: "metrics:heartbeat" });
    if (closed) return;
    for (const task of tasks) pending.add(task);
    void flush();
  }, 15000);
  void flush();
}
