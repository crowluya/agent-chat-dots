import assert from "node:assert/strict";
const group = "44444444-4444-4444-8444-444444444444",
  workspace = "11111111-1111-4111-8111-111111111111";
export async function reviewCaptainReturn(page) {
  const checks = [];
  const check = (name, ok) => {
    assert.ok(ok, name);
    checks.push(name);
    console.log("PASS", name);
  };
  const state = async () =>
    JSON.parse((await page.fetch("/__qa/handoff")).body);
  const setup = async (mode) => {
    await page.fetch("/__qa/handoff?mode=" + mode);
    await page.reload();
    await page.waitForSelector(".group-handoff-status");
  };
  await setup("captain-resumable");
  await page.waitForSelector(".group-handoff-status button:not([disabled])");
  check(
    "a previously blocked captain reply offers explicit continuation",
    await page.evaluate(() => {
      const s = document.querySelector(".group-handoff-status");
      return (
        s.textContent.includes("已参与此转交链") && !!s.querySelector("button")
      );
    }),
  );
  check(
    "loading old history never resumes the captain automatically",
    (await state()).calls.length === 0,
  );
  await page.click(
    '.group-handoff-status button:has-text("Continue this handoff")',
  );
  await page.waitForFunction(() =>
    document
      .querySelector(".group-handoff-status")
      ?.textContent.includes("Mika · Replying"),
  );
  const calls = (await state()).calls;
  check(
    "continuation posts once to the original reply with workspace scope",
    calls.length === 1 &&
      calls[0].path === `/app/groups/${group}/messages/g1/handoffs` &&
      calls[0].workspace === workspace,
  );
  check(
    "the captain's delivery state replaces its previous blocked status",
    await page.evaluate(
      () =>
        !document
          .querySelector(".group-handoff-status")
          .textContent.includes("未重复唤醒"),
    ),
  );
  await page.reload();
  await page.waitForFunction(() =>
    document
      .querySelector(".group-handoff-status")
      ?.textContent.includes("Mika · Replying"),
  );
  check(
    "refresh never repeats an accepted captain continuation",
    (await state()).calls.length === 1,
  );
  await setup("captain-completed");
  await page.waitForFunction(() =>
    document
      .querySelector(".group-handoff-status")
      ?.textContent.includes("Mika · Replied"),
  );
  check(
    "a completed captain reply has no continuation control",
    await page.evaluate(
      () => !document.querySelector(".group-handoff-status button"),
    ),
  );
  await setup("denied");
  await page.waitForSelector(".group-handoff-status button:not([disabled])");
  await page.click(
    '.group-handoff-status button:has-text("Continue this handoff")',
  );
  await page.waitForFunction(() =>
    document
      .querySelector('[role="alert"]')
      ?.textContent.includes("无权恢复转交"),
  );
  check(
    "native permission denial is shown without starting another transfer",
    (await state()).calls.length === 1,
  );
  await page.reload();
  await page.waitForSelector(".group-handoff-status");
  check(
    "a denied transfer is never retried by history reload",
    (await state()).calls.length === 1,
  );
  return { checks, fixtureOnly: true, independentQA: false };
}
