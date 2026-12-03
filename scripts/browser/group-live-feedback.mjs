// Isolated UI contract: mobile-fixture-server.mjs --live-feedback.
export async function verifyGroupLiveFeedback({ page, output }) {
  const checks = [];
  const check = (value, name) => {
    if (!value) throw Error(name);
    checks.push(name);
    console.log("PASS", name);
  };
  const qa = async (query) =>
    JSON.parse((await page.fetch("/__qa/feedback?" + query)).body);
  const post = async (data) =>
    page.fetch("/__qa/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  const group =
    "http://127.0.0.1:4484/#/chat/groups/44444444-4444-4444-8444-444444444444";
  const first = "我先核对导出逻辑。",
    second = "已定位缺失字段，正在修复。",
    final = "处理完成，已交付。";
  await page.goto(group);
  await qa("reset=1&delay=2500&status=200");
  await page.fetch("/__qa/metrics?enabled=1&offline=0&tokens=850");
  await page.reload();
  await page.waitForSelector(
    '.native-chat-reply[data-metric-transport="push"]',
  );
  check(
    await page.evaluate(() =>
      document
        .querySelector(".native-chat-reply")
        .textContent.includes("思考中"),
    ),
    "initial running status shows the requested thinking label",
  );
  const start = await page.evaluate(() => performance.now());
  await post({ seq: 1, type: "text", content: first });
  await page.waitForFunction(
    (text) =>
      document.querySelector(".native-chat-reply")?.textContent.includes(text),
    first,
    { timeout: 1000 },
  );
  const pushMs = await page.evaluate(
    (start) => Math.round(performance.now() - start),
    start,
  );
  check(
    pushMs < 1000 && (await qa("")).rows.length === 0,
    "first pushed feedback appears before any REST transcript or final answer",
  );
  check(
    await page.evaluate(() =>
      document
        .querySelector(".reply-typing")
        .textContent.includes("思考中"),
    ),
    "active reply keeps the requested thinking label after receiving feedback",
  );
  await post({ seq: 1, type: "text", content: first });
  check(
    await page.evaluate(
      (text) =>
        document.querySelector(".native-chat-reply").textContent.split(text)
          .length -
          1 ===
        1,
      first,
    ),
    "replayed push does not duplicate feedback",
  );
  await post({
    seq: 99,
    type: "text",
    task_id: "77777777-7777-4777-8777-777777777777",
    content: "OTHER_TASK_PRIVATE",
  });
  check(
    await page.evaluate(
      () =>
        !document
          .querySelector(".issue-group-room")
          .textContent.includes("OTHER_TASK_PRIVATE"),
    ),
    "another task cannot inject text into this group reply",
  );
  await post({
    seq: 2,
    type: "tool_use",
    tool: "shell",
    call_id: "call-live",
    input: { cmd: "node --test" },
  });
  await page.waitForSelector(".native-chat-reply .tool-activity");
  check(
    await page.evaluate(
      (text) =>
        document.querySelector(".native-chat-reply").textContent.includes(text),
      first,
    ),
    "first commentary remains visible while tool work starts",
  );
  await post({
    seq: 1,
    type: "text",
    content: first,
    persist: true,
    emit: false,
  });
  await post({
    seq: 2,
    type: "tool_use",
    tool: "shell",
    call_id: "call-live",
    input: { cmd: "node --test" },
    persist: true,
    emit: false,
  });
  await qa("delay=0");
  await post({
    seq: 3,
    type: "tool_result",
    tool: "shell",
    call_id: "call-live",
    content: "checks passed",
    persist: true,
  });
  await post({
    seq: 4,
    type: "text",
    content: second,
    persist: true,
    emit: false,
  });
  await page.waitForFunction(
    (text) =>
      document.querySelector(".native-chat-reply")?.textContent.includes(text),
    second,
    { timeout: 6000 },
  );
  check(
    await page.evaluate(
      (text) =>
        document.querySelector(".native-chat-reply").textContent.includes(text),
      first,
    ),
    "REST backfill after missed push preserves earlier streamed commentary",
  );
  const baseline = (await qa("")).reads.length;
  await page.waitForFunction(
    async (n) =>
      (await (await fetch("/__qa/feedback")).json()).reads.length >= n + 4,
    baseline,
    { timeout: 3500 },
  );
  const reads = (await qa("")).reads.slice(baseline),
    gaps = reads.slice(1).map((r, i) => r.at - reads[i].at);
  check(
    gaps.length >= 3 && gaps.every((g) => g < 1000),
    "text still polls each half-second while metric SSE is connected",
  );
  await post({ seq: 4, type: "text", content: second });
  check(
    await page.evaluate(
      (text) =>
        document.querySelector(".native-chat-reply").textContent.split(text)
          .length -
          1 ===
        1,
      second,
    ),
    "REST and pushed copies reconcile into one feedback block",
  );
  await post({ seq: 5, type: "text", content: final, persist: true });
  await page.fetch("/__qa/state?phase=3");
  await page.waitForFunction(
    () => !document.querySelector(".reply-typing"),
    undefined,
    { timeout: 6000 },
  );
  await page.waitForFunction(
    () => !!document.querySelector('[data-group-seq="3"] .native-chat-reply'),
    undefined,
    { timeout: 6000 },
  );
  check(
    await page.evaluate(
      ({ first, second, final }) => {
        const text = document.querySelector(
          '[data-group-seq="3"] .native-chat-reply',
        ).textContent;
        return (
          text.includes(first) &&
          text.includes(second) &&
          text.split(final).length - 1 === 1
        );
      },
      { first, second, final },
    ),
    "handover to saved history preserves feedback and shows final exactly once",
  );
  await qa("status=403");
  await page.click(".native-chat-reply .tool-activity-toggle");
  // Re-enter active state to exercise prompt access revocation on the fast lane.
  await page.fetch("/__qa/state?phase=0");
  await page.reload();
  await page.waitForSelector(".native-chat-reply");
  await page.waitForFunction(
    () => document.querySelector(".native-chat-reply .reference-error"),
    undefined,
    { timeout: 5000 },
  );
  await post({ seq: 8, type: "text", content: "DENIED_PUSH_SHOULD_NOT_SHOW" });
  check(
    await page.evaluate(
      () =>
        !document
          .querySelector(".native-chat-reply")
          .textContent.includes("DENIED_PUSH_SHOULD_NOT_SHOW") &&
        !document.querySelector(".reply-typing"),
    ),
    "denied task reads do not leave stale streamed text or a permanent thinking state",
  );
  await qa("status=200");
  await page.evaluate(() =>
    document
      .querySelector(".native-chat-reply .reference-error button")
      ?.click(),
  );
  await page.waitForFunction(
    (text) =>
      document.querySelector(".native-chat-reply")?.textContent.includes(text),
    second,
    { timeout: 5000 },
  );
  check(true, "authorized retry recovers transcript after read failure");
  const result = {
    checks,
    pushMs,
    pollGaps: gaps,
    independentQA: false,
    method: "author isolated browser self-check, no live Agent execution",
  };
  await (
    await import("node:fs/promises")
  ).writeFile(output, JSON.stringify(result, null, 2) + "\n");
  return result;
}
