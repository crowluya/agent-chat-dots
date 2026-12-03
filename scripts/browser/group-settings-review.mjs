// Author self-check against mobile-fixture-server.mjs --group-settings.
// Import from ego-browser nodejs and pass the current goal's Page and an
// absolute evidence output path. The fixture executes no real agents.
export async function verifyGroupSettings({ page, output }) {
  const assert = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const groupID = "44444444-4444-4444-8444-444444444444";
  const workspace = "11111111-1111-4111-8111-111111111111";
  const endpoint = `/app/groups/${groupID}`;
  const results = [];
  const viewport = (width, height = 812) =>
    page.cdp("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width <= 760,
    });
  const open = async () => {
    await page.goto(`http://127.0.0.1:4484/#/chat/groups/${groupID}`);
    await page.reload();
    await page.waitForSelector('[aria-label="群记录与记忆"]', {
      timeout: 15000,
    });
    await page.click('[aria-label="群记录与记忆"]');
    await page.click('text="编辑群设置"');
    await page.waitForSelector(".group-member-section");
  };
  const save = ".group-settings-actions .button.primary";
  const search = ".group-member-search input";
  const read = async () =>
    JSON.parse(
      (await page.fetch(endpoint, { headers: { "x-workspace-id": workspace } }))
        .body,
    );
  const layout = async (label, members) => {
    const data = await page.evaluate((members) => {
      const m = document.querySelector("dialog[open]");
      const rect = (e) => {
        const r = e.getBoundingClientRect();
        return {
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          height: r.height,
        };
      };
      const action = m.querySelector(
        members ? ".group-member-mobile-done" : ".group-settings-actions",
      );
      return {
        width: innerWidth,
        height: innerHeight,
        modal: rect(m),
        action: rect(action),
        overflow: m.scrollWidth - m.clientWidth,
        rowDirection: getComputedStyle(m.querySelector(".group-agent-choice"))
          .flexDirection,
        rowHeight: m
          .querySelector(".group-agent-choice")
          .getBoundingClientRect().height,
        controls: [
          ...m.querySelectorAll(
            ".group-agent-option > button,.group-member-filters button,.modal-heading button",
          ),
        ]
          .filter((e) => e.getBoundingClientRect().height)
          .map(rect),
      };
    }, members);
    assert(
      data.modal.left >= -1 &&
        data.modal.right <= data.width + 1 &&
        data.overflow <= 1,
      `Overflow: ${label} ${JSON.stringify(data)}`,
    );
    assert(
      data.action.top >= 0 && data.action.bottom <= data.height + 1,
      `Action offscreen: ${label}`,
    );
    if (members || data.width > 760)
      assert(
        data.rowDirection === "row" &&
          data.rowHeight >= 64 &&
          (label.includes("large text") || data.rowHeight <= 80),
        `Row layout: ${label}`,
      );
    assert(
      data.controls.every((r) => r.height >= 44),
      `Small target: ${label}`,
    );
    results.push({ label, ...data });
  };
  for (const [width, height] of [
    [375, 812],
    [430, 932],
    [760, 812],
    [812, 375],
    [1280, 900],
  ]) {
    await viewport(width, height);
    await open();
    await layout(`${width}x${height} settings`, false);
    if (width <= 760) {
      await page.click(".group-mobile-member-entry");
      await layout(`${width}x${height} picker`, true);
      await page.click(".group-member-mobile-done button");
      assert(
        await page.evaluate(
          () =>
            !!document.querySelector("dialog[open]") &&
            document.activeElement ===
              document.querySelector(".group-mobile-member-entry"),
        ),
        "Return must retain modal and restore focus",
      );
    }
  }
  await viewport(1280, 900);
  await open();
  await page.fill(search, " FIXTURE ");
  assert(
    await page.evaluate(
      () => document.querySelectorAll(".group-agent-choice").length === 35,
    ),
    "Model search failed",
  );
  await page.fill(search, "不存在的成员");
  assert(
    await page.evaluate(() =>
      document
        .querySelector(".group-member-directory")
        .textContent.includes("没有匹配"),
    ),
    "No results feedback missing",
  );
  await page.fill(search, "");
  await page.click('[aria-label="查看Mika简介"]');
  assert(
    await page.evaluate(() =>
      document
        .querySelector(".group-agent-detail")
        .textContent.includes("fixture"),
    ),
    "Detail missing",
  );
  await page.click('[aria-label="关闭智能体简介"]');
  await page.click(".group-roster-identity strong >> nth=0");
  assert(
    await page.evaluate(
      () => document.querySelectorAll(".group-roster-member").length === 2,
    ),
    "Name click must not remove member",
  );
  await page.click('[aria-label="移除Mika"]');
  assert(
    await page.evaluate(
      () =>
        document.querySelector(".group-settings-actions .primary").disabled &&
        !!document.querySelector(".group-captain-warning"),
    ),
    "Captain removal must require explicit choice",
  );
  await page.click(".group-set-captain");
  await page.click(save);
  await page.waitForSelector(".group-link-preview");
  assert(
    await page.evaluate(
      () => document.querySelectorAll(".group-roster-member").length === 1,
    ),
    "Save preflight silently restored a linked member",
  );
  await page.click(".group-link-preview .primary");
  assert(
    await page.evaluate(
      () => document.querySelectorAll(".group-roster-member").length === 2,
    ),
    "Save preflight confirmation failed",
  );
  await page.focus('[aria-label="群名称"]');
  await page.fill('[aria-label="群名称"]', "群设置界面自测");
  await page.fill('[aria-label="群说明"]', "保存失败时保留这段草稿");
  await page.fetch("/__qa/group-settings?saveStatus=503");
  await page.click(save);
  await page.waitForSelector('.group-settings-actions [role="alert"]');
  assert(
    await page.evaluate(
      () =>
        document.querySelector('[aria-label="群名称"]').value ===
          "群设置界面自测" &&
        document.querySelector('[aria-label="群说明"]').value ===
          "保存失败时保留这段草稿" &&
        document.querySelectorAll(".group-roster-member").length === 2,
    ),
    "Failed save lost draft",
  );
  await page.fetch("/__qa/group-settings?saveStatus=200");
  const current = await read();
  const concurrent = await page.fetch(endpoint, {
    method: "PATCH",
    headers: {
      "x-workspace-id": workspace,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      ...current,
      title: "其他窗口保存的名称",
      expected_revision: current.revision,
    }),
  });
  assert(concurrent.ok, "Concurrent fixture write failed");
  await page.click(save);
  await page.waitForSelector(".group-settings-actions .inline-error button");
  assert(
    await page.evaluate(
      () =>
        document.querySelector('[aria-label="群名称"]').value ===
          "群设置界面自测" &&
        document.querySelectorAll(".group-roster-member").length === 2,
    ),
    "Revision conflict lost draft",
  );
  await page.click(".group-settings-actions .inline-error button");
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="群名称"]').value ===
      "其他窗口保存的名称",
  );
  await page.click('[aria-label="移除hermes-researcher"]');
  await page.click(".group-settings-links > summary");
  const project = await page.evaluate(
    () =>
      document.querySelector(
        '[aria-label="添加关联项目"] option:not([value=""])',
      ).value,
  );
  await page.selectOption('[aria-label="添加关联项目"]', project);
  await page.waitForSelector(".group-link-preview");
  assert(
    await page.evaluate(
      () =>
        document.querySelectorAll(".group-roster-member").length === 1 &&
        document.querySelector(".group-settings-actions .primary").disabled,
    ),
    "Import applied before confirmation",
  );
  await page.click(".group-link-preview .button:not(.primary)");
  assert(
    await page.evaluate(
      () =>
        document.querySelectorAll(".group-roster-member").length === 1 &&
        !document.querySelector(".group-link-preview"),
    ),
    "Cancelling import changed members",
  );
  await page.selectOption('[aria-label="添加关联项目"]', project);
  await page.waitForSelector(".group-link-preview");
  await page.click(".group-link-preview .primary");
  assert(
    await page.evaluate(
      () => document.querySelectorAll(".group-roster-member").length === 2,
    ),
    "Confirmed import missing or duplicated member",
  );
  const unselected = await page.evaluate(() =>
    [...document.querySelectorAll(".group-agent-choice input:not(:checked)")]
      .slice(0, 28)
      .map((e) => e.getAttribute("aria-label")),
  );
  // Native DOM clicks exercise the controlled checkboxes for the bulk cap
  // check; ordinary row and removal interactions above use pointer actions.
  for (const label of unselected) {
    await page.evaluate(
      (label) => document.querySelector(`[aria-label="${label}"]`).click(),
      label,
    );
    await page.waitForFunction(
      (label) => document.querySelector(`[aria-label="${label}"]`).checked,
      label,
    );
  }
  assert(
    await page.evaluate(
      () =>
        document.querySelectorAll(".group-agent-choice input:checked")
          .length === 30 &&
        document.querySelectorAll(".group-agent-choice input:disabled")
          .length === 5,
    ),
    "30-member cap failed",
  );
  await page.click(".group-member-filters button >> nth=1");
  assert(
    await page.evaluate(
      () => document.querySelectorAll(".group-roster-member").length === 30,
    ),
    "Selected filter missing members",
  );
  await page.click(".group-member-filters button >> nth=0");
  await page.focus('[aria-label="群名称"]');
  await page.fill('[aria-label="群名称"]', "群设置界面自测完成");
  await page.click(save);
  await page.waitForFunction(() => !document.querySelector("dialog[open]"));
  const persisted = await read();
  assert(
    persisted.title === "群设置界面自测完成" &&
      persisted.agent_ids.length === 30 &&
      persisted.captain_id === current.captain_id &&
      persisted.project_ids.includes(project),
    "Saved settings did not persist",
  );
  await open();
  assert(
    await page.evaluate(
      () =>
        document.querySelector('[aria-label="群名称"]').value ===
          "群设置界面自测完成" &&
        document.querySelectorAll(".group-roster-member").length === 30,
    ),
    "Reopened settings differ from persisted result",
  );
  await page.click(".group-settings-actions .button:not(.primary)");
  await viewport(375, 812);
  await page.cdp("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await open();
  await page.click(".group-mobile-member-entry");
  await page.evaluate(() => {
    const style = document.createElement("style");
    style.id = "group-review-large-text";
    style.textContent =
      "dialog :is(button,input,strong,small,p,summary,h2,h3,h4,span) {font-size:24px!important;line-height:1.5!important}";
    document.head.append(style);
  });
  await layout("375px reduced motion and large text", true);
  await page.press(search, "Escape");
  assert(
    await page.evaluate(
      () =>
        !!document.querySelector("dialog[open]") &&
        !document.querySelector(".is-picking-members"),
    ),
    "Escape must return to settings first",
  );
  await page.click(".group-settings-actions .button:not(.primary)");
  await page.evaluate(() =>
    document.getElementById("group-review-large-text")?.remove(),
  );
  const fs = await import("node:fs/promises");
  const evidence = {
    kind: "Author isolated browser self-check; no independent QA or real Agent execution",
    checks: [
      "responsive layout",
      "model search and empty results",
      "member detail",
      "explicit captain replacement",
      "503 draft retention",
      "real revision conflict and reload",
      "link preview cancellation and confirmation",
      "30 member limit",
      "save and reopen persistence",
      "mobile focus and Escape",
    ],
    results,
  };
  await fs.writeFile(output, JSON.stringify(evidence, null, 2) + "\n");
  console.log(
    JSON.stringify({
      checks: evidence.checks,
      layouts: results.length,
      persistedMembers: persisted.agent_ids.length,
    }),
  );
}
