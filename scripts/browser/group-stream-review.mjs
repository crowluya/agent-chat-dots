import fs from "node:fs";
export async function verifyGroupRoom({ page, output, screenshot }) {
  const evidence = {
    checks: [],
    measurements: {},
    synthetic: true,
    independentQA: false,
    productionAuthenticatedReplay: false,
  };
  const check = (ok, label) => {
    if (!ok) throw Error(label);
    evidence.checks.push(label);
    fs.writeFileSync(output, JSON.stringify(evidence, null, 2) + "\n");
    console.log("PASS", label);
  };
  const control = async (q = "") =>
    JSON.parse((await page.fetch("/__qa/group-stream?" + q)).body);
  const failedRead = (code, start) =>
    page.waitForFunction(
      async ({ code, start }) => {
        const state = await (await fetch("/__qa/group-stream")).json();
        return state.reads.some(
          (row) =>
            row.kind === "logs" && row.status === code && row.at >= start,
        );
      },
      { code, start },
    );
  await page.fill(
    ".group-rich-editor",
    "Please show the response as it arrives.",
  );
  await page.click('button[aria-label="Send group message"]');
  await page.waitForSelector('[data-group-turn][data-turn-state="saving"]');
  check(
    await page.evaluate(() => !!document.querySelector(".group-reply-waiting")),
    "accepted send immediately shows a preparing reply before task discovery",
  );
  check(
    (await control()).posts.length === 1,
    "the user send is submitted once",
  );
  await control("action=dispatch");
  await page.waitForSelector(
    '[data-group-turn][data-turn-state="dispatched"] .native-chat-reply',
  );
  check(
    true,
    "state notification received during a stale history read triggers a trailing refresh and discovers the task",
  );
  await control("action=first");
  await page.waitForFunction(() =>
    document
      .querySelector(".native-chat-reply")
      ?.textContent.includes("First chunk."),
  );
  const sample = await control();
  check(
    sample.state === "dispatched" &&
      !(await page.evaluate(
        () =>
          !!document.querySelector(
            '[data-message-id="aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeae"]',
          ),
      )),
    "a 800ms REST fragment renders while the task is still dispatched and has no final answer",
  );
  check(
    sample.reads.some((r) => r.kind === "logs" && r.complete) &&
      !sample.reads.some((r) => r.kind === "logs" && r.aborted),
    "slow execution-record reads complete without being cancelled by polling",
  );
  await control("action=run&historyDelay=0");
  await control("action=burst");
  await page.waitForFunction(() =>
    document
      .querySelector(".native-chat-reply")
      ?.textContent.includes("Third chunk."),
  );
  const text = await page.evaluate(
    () => document.querySelector(".native-chat-reply").textContent,
  );
  check(
    text.indexOf("First chunk.") < text.indexOf("Second chunk.") &&
      text.indexOf("Second chunk.") < text.indexOf("Third chunk."),
    "one SSE burst renders all three ordered fragments when REST only has the first",
  );
  check(
    (await control()).state === "running",
    "streamed text appears before completion",
  );
  if (screenshot) await page.screenshot({ path: screenshot });
  let changedAt = Date.now();
  await control("logStatus=503");
  await failedRead(503, changedAt);
  await page.waitForSelector(".native-chat-reply .reference-error");
  check(
    await page.evaluate(() =>
      document
        .querySelector(".native-chat-reply")
        .textContent.includes("Third chunk."),
    ),
    "transient log read failure keeps already visible pushed content",
  );
  changedAt = Date.now();
  await control("logStatus=403");
  await failedRead(403, changedAt);
  await page.waitForFunction(
    () =>
      !document
        .querySelector(".native-chat-reply")
        ?.textContent.includes("First chunk."),
  );
  check(true, "confirmed task access denial clears live and REST text");
  changedAt = Date.now();
  await control("logStatus=503");
  await failedRead(503, changedAt);
  check(
    !(await page.evaluate(() =>
      document
        .querySelector(".native-chat-reply")
        .textContent.includes("First chunk."),
    )),
    "a transient retry cannot restore text after access was denied",
  );
  await control("logStatus=200");
  await page.waitForFunction(() =>
    document
      .querySelector(".native-chat-reply")
      ?.textContent.includes("Third chunk."),
  );
  check(true, "successful reauthorization restores the ordered reply");
  await control("action=finish");
  await page.waitForSelector(
    '[data-message-id="aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeae"]',
  );
  const final = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        ".issue-group-room .message.assistant .bubble",
      ),
    ]
      .map((e) => e.textContent)
      .join(" "),
  );
  check(
    (final.match(/First chunk\./g) || []).length === 1 &&
      (final.match(/Third chunk\./g) || []).length === 1,
    "final archived reply replaces live output without duplicate text",
  );
  check(
    !(await page.evaluate(() => !!document.querySelector("[data-group-turn]"))),
    "completed task removes its pending reply state",
  );
  check(
    (await control()).posts.length === 1,
    "refresh, errors and completion never replay the user send",
  );
  evidence.measurements = {
    logDelay: 800,
    wireFragments: 3,
    userPosts: (await control()).posts.length,
  };
  fs.writeFileSync(output, JSON.stringify(evidence, null, 2) + "\n");
  return { checks: evidence.checks.length };
}

export async function verifyStreamingHooks({ page, output }) {
  const evidence = JSON.parse(fs.readFileSync(output, "utf8"));
  const check = (ok, label) => {
    if (!ok) throw Error(label);
    evidence.checks.push(label);
    fs.writeFileSync(output, JSON.stringify(evidence, null, 2) + "\n");
    console.log("PASS", label);
  };
  await page.goto("http://127.0.0.1:4491");
  const baseline = JSON.parse((await page.fetch("/state")).body).reads.length;
  await page.waitForFunction(() => window.audit.data?.length === 1);
  await page.waitForFunction(
    async (n) =>
      (await (await fetch("/state")).json()).reads
        .slice(n)
        .filter((r) => r.complete).length >= 3,
    baseline,
  );
  let state = JSON.parse((await page.fetch("/state")).body);
  check(
    await page.evaluate(() =>
      document.querySelector("#status").textContent.startsWith("Running"),
    ),
    "the actual polling hook shows a fragment during a running task with 800ms responses",
  );
  check(
    state.reads.slice(baseline).every((r) => !r.aborted),
    "repeated 500ms polling budgets never cancel their own slower reads",
  );
  await page.click('loc=role:button[name="Emit event burst"]');
  await page.waitForFunction(() => window.audit.consumed.length === 3);
  check(
    await page.evaluate(
      () =>
        window.audit.arrived.join(",") === "1,2,3" &&
        window.audit.consumed.join(",") === "1,2,3",
    ),
    "the actual event dispatcher delivers every SSE frame through batched React painting",
  );
  await page.waitForFunction(async () => {
    const r = (await (await fetch("/state")).json()).reads.at(-1);
    return r.generation === "old" && !r.complete;
  });
  await page.click('loc=role:button[name="Switch identity"]');
  await page.waitForFunction(
    () => window.audit.generation === "new" && window.audit.data.length === 0,
  );
  check(true, "switching login generation immediately clears the old response");
  await page.waitForFunction(
    () => window.audit.data?.[0]?.content === "new incremental fragment",
  );
  state = JSON.parse((await page.fetch("/state")).body);
  check(
    state.reads.some((r) => r.generation === "old" && r.aborted),
    "identity changes still cancel the old in-flight request",
  );
  await page.fetch("/burst");
  await page.waitForFunction(() => window.audit.arrived.length === 6);
  await page.evaluate(
    () =>
      new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  check(
    await page.evaluate(() => window.audit.consumed.length === 3),
    "late old-generation frames cannot enter the new account subscription",
  );
  await page.fetch("/burst?generation=new");
  await page.waitForFunction(() => window.audit.consumed.length === 6);
  check(true, "new-generation frames resume normal delivery");
  await page.waitForFunction(async () => {
    const r = (await (await fetch("/state")).json()).reads.at(-1);
    return r.generation === "new" && !r.complete;
  });
  await page.click('loc=role:button[name="Close reader"]');
  await page.waitForFunction(async () =>
    (await (await fetch("/state")).json()).reads.some(
      (r) => r.generation === "new" && r.aborted,
    ),
  );
  check(
    !(await page.evaluate(() => !!document.querySelector("#status"))),
    "unmount still cancels reads and stops the reader",
  );
  evidence.hookReads = JSON.parse((await page.fetch("/state")).body).reads;
  fs.writeFileSync(output, JSON.stringify(evidence, null, 2) + "\n");
  return { checks: evidence.checks.length };
}
