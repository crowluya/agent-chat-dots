async (page) => {
  page.setDefaultTimeout(8000);
  const results = [],
    errors = [];
  const vncStreams = [];
  page.on("websocket", (socket) => {
    if (socket.url().includes("/app/vnc/stream/"))
      vncStreams.push(socket.url());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  const assert = (ok, text) => {
    if (!ok) throw Error(text);
    results.push(text);
  };
  const controls = "__VNC_FIXTURE_CONTROLS__";
  const output = "__VNC_OUTPUT__";
  const base = "__VNC_SECURE_ORIGIN__";
  const state = async () => await (await page.request.get(controls)).json();
  const waitState = async (predicate) => {
    for (let i = 0; i < 40; i++) {
      const s = await state();
      if (predicate(s)) return s;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const s = await state();
    throw Error(
      `Native VNC business state did not converge after ${results.at(-1)}: ${JSON.stringify({ active: s.active, connections: s.connections, keyEvents: s.keyEvents.slice(-8) })}`,
    );
  };
  const native = await state();
  await page.addInitScript(() => {
    const NativeWebSocket = window.WebSocket;
    window.WebSocket = new Proxy(NativeWebSocket, {
      construct(Target, args) {
        const socket = new Target(...args);
        socket.addEventListener("message", (event) => {
          if (
            window.__qaSuppressLatency &&
            typeof event.data === "string" &&
            socket.url.includes("/app/vnc/stream/")
          )
            event.stopImmediatePropagation();
        });
        return socket;
      },
    });
  });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.request.delete(base + "/app/session", {
    headers: { "X-Agent-Chat": "1" },
  });
  await page.goto(base + "/");
  await page.getByRole("button", { name: "访问令牌", exact: true }).click();
  await page
    .getByPlaceholder("在 Multica 个人设置中创建")
    .fill("mul_vnc_fixture");
  await page.getByRole("button", { name: "登录并继续", exact: true }).click();
  await page.getByRole("heading", { name: "聊天", exact: true }).waitFor();
  await page.goto(
    base + "/#/chat/sessions/22222222-2222-4222-8222-222222222222",
  );
  await page.getByRole("button", { name: "远程桌面", exact: true }).click();
  const panel = page.getByRole("complementary", {
    name: "VNC 验证助手的远程桌面",
    exact: true,
  });
  await panel.waitFor();
  assert(
    await panel
      .getByRole("heading", { name: "VNC 验证助手 的电脑", exact: true })
      .isVisible(),
    "Private Agent opens its runtime desktop pane beside chat",
  );
  assert(
    (await panel
      .getByLabel("VNC IP 地址", { exact: true })
      .getAttribute("placeholder")) === "*****",
    "The disconnected IP field starts masked with five stars",
  );
  await panel
    .getByRole("button", { name: "显示 IP 地址", exact: true })
    .click();
  await panel.getByRole("textbox", { name: "VNC IP 地址" }).fill("127.0.0.1");
  await panel
    .getByRole("button", { name: "隐藏 IP 地址", exact: true })
    .click();
  assert(
    (await panel.getByLabel("VNC IP 地址", { exact: true }).inputValue()) ===
      "*****",
    "The eye toggle masks the form IP without losing the connection target",
  );
  await panel
    .getByRole("spinbutton", { name: "VNC 端口" })
    .fill(String(native.port));
  await page.screenshot({ path: output + "/desktop-connection-form.png" });
  await panel.getByRole("button", { name: "连接电脑", exact: true }).click();
  await panel.getByLabel("认证密码", { exact: true }).waitFor();
  assert(true, "Real RFB password challenge opens credentials form");
  await panel.getByLabel("认证密码", { exact: true }).fill("wrong-password");
  await panel.getByRole("button", { name: "继续连接", exact: true }).click();
  await panel.getByRole("alert").filter({ hasText: "认证失败" }).waitFor();
  assert(
    true,
    "Wrong password is rejected by the native RFB server and shown in UI",
  );
  await page.screenshot({ path: output + "/authentication-error.png" });
  await panel.getByText("连接凭据（可选）", { exact: true }).click();
  await panel.getByLabel("VNC 密码", { exact: true }).fill("vnc-test");
  await panel.getByRole("button", { name: "连接电脑", exact: true }).click();
  await panel
    .getByRole("button", { name: "允许键鼠控制", exact: true })
    .waitFor({ timeout: 20000 });
  const canvas = panel.getByLabel("远程桌面画面", { exact: true });
  await canvas.waitFor();
  await page.waitForFunction(
    () => {
      const c = document.querySelector('canvas[aria-label="远程桌面画面"]');
      return (
        c &&
        c.width === 960 &&
        c.height === 600 &&
        c.getContext("2d").getImageData(40, 80, 1, 1).data[3] === 255
      );
    },
    undefined,
    { timeout: 10000 },
  );
  const frame = await canvas.evaluate((el) => ({
    width: el.width,
    height: el.height,
    pixel: Array.from(el.getContext("2d").getImageData(40, 80, 1, 1).data),
  }));
  assert(
    frame.width === 960 && frame.height === 600 && frame.pixel[3] === 255,
    "noVNC decodes a real 960×600 RFB framebuffer into canvas",
  );
  assert(
    (await state()).authenticated === native.authenticated + 1,
    "Native DES VNC challenge succeeds with the correct password",
  );
  const retainedCanvas = await canvas.elementHandle();
  const retained = await state();
  await panel
    .getByRole("button", { name: "允许键鼠控制", exact: true })
    .click();
  await canvas.focus();
  await canvas.hover({ position: { x: 50, y: 50 } });
  await page.mouse.down();
  await page.keyboard.down("Shift");
  await waitState((s) =>
    s.keyEvents.some((event) => event.down && event.key === 65505),
  );
  const navigate = async (route) => {
    await page.evaluate((route) => {
      location.hash = route;
    }, route);
  };
  await navigate("/chat/groups/77777777-7777-4777-8777-777777777777");
  await page.locator(".issue-group-room").waitFor();
  await panel.waitFor({ state: "hidden" });
  await waitState((s) =>
    s.keyEvents.some((event) => !event.down && event.key === 65505),
  );
  assert(
    (await state()).pointerEvents.at(-1)?.mask === 0,
    "Hiding a desktop releases a held remote mouse button before making it read-only",
  );
  await page.mouse.up();
  await page.keyboard.up("Shift");
  const hiddenKeys = (await state()).keyEvents.length;
  await page.keyboard.press("b");
  assert(
    (await state()).active === retained.active &&
      (await state()).keyEvents.length === hiddenKeys,
    "Switching chat releases held keys, blocks hidden desktop input, and keeps its native RFB connection",
  );
  await navigate("/chat/sessions/22222222-2222-4222-8222-222222222222");
  await panel.waitFor();
  assert(
    await retainedCanvas.evaluate(
      (node) =>
        node.isConnected &&
        node === document.querySelector('canvas[aria-label="远程桌面画面"]'),
    ),
    "Returning from a group restores the same private desktop canvas without remounting",
  );
  await navigate("/agents");
  await panel.waitFor({ state: "hidden" });
  await navigate("/chat/sessions/22222222-2222-4222-8222-222222222222");
  await panel.waitFor();
  const returned = await state();
  assert(
    returned.connections === retained.connections &&
      returned.authenticated === retained.authenticated &&
      returned.active === retained.active,
    "Leaving the Chat module and returning preserves the authenticated socket without reconnecting or another password challenge",
  );
  assert(
    await retainedCanvas.evaluate(
      (node) =>
        node.isConnected &&
        node.width === 960 &&
        node.getContext("2d").getImageData(40, 80, 1, 1).data[3] === 255,
    ),
    "The original decoded framebuffer survives chat and module navigation",
  );
  await panel.getByRole("button", { name: "切回只读", exact: true }).click();
  await page.getByRole("button", { name: "智能体信息", exact: true }).click();
  await panel.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "远程桌面", exact: true }).click();
  await panel.waitFor();
  assert(
    (await state()).connections === retained.connections,
    "Opening the info drawer and restoring the desktop keeps the existing connection",
  );
  const before = await state();
  const address = panel.getByLabel("VNC 地址", { exact: true });
  assert(
    (await address.textContent()).includes("*****") &&
      !(await address.getAttribute("title")),
    "Connected IP defaults to stars and does not leak via a tooltip",
  );
  await panel
    .getByRole("button", { name: "显示 IP 地址", exact: true })
    .click();
  assert(
    (await address.textContent()).includes("127.0.0.1"),
    "The eye reveals the connected IP on demand",
  );
  await panel
    .getByRole("button", { name: "隐藏 IP 地址", exact: true })
    .click();
  await panel.getByRole("button", { name: "画面设置", exact: true }).click();
  assert(
    (await panel.getByLabel("实际接收分辨率").textContent()).includes(
      "960 × 600",
    ),
    "Settings report the actual RFB framebuffer dimensions",
  );
  assert(
    await panel.getByRole("combobox", { name: "远端发送分辨率" }).isDisabled(),
    "A server without ExtendedDesktopSize support cannot falsely apply remote resolution",
  );
  await panel
    .getByRole("combobox", { name: "网页接收显示比例" })
    .selectOption("0.5");
  await page.waitForFunction(() => {
    const c = document.querySelector('canvas[aria-label="远程桌面画面"]');
    return (
      c.width === 960 && Math.abs(c.getBoundingClientRect().width - 480) < 1
    );
  });
  assert(
    (await state()).resizeRequests.length === 0,
    "50% local display preserves received pixels and sends no remote resize request",
  );
  await panel
    .getByRole("combobox", { name: "VNC 传输画质" })
    .selectOption("smooth");
  await waitState(
    (s) =>
      s.encodings.at(-1).includes(-30) && s.encodings.at(-1).includes(-250),
  );
  assert(
    true,
    "Smooth mode transmits quality 2 and compression 6 to the native RFB server",
  );
  const latency = panel.getByLabel("VNC 网络延迟", { exact: true });
  await page.waitForFunction(() =>
    /延迟 \d+ ms/.test(
      document.querySelector(".remote-desktop-latency")?.textContent || "",
    ),
  );
  assert(
    await latency.isVisible(),
    "Live VNC transport RTT appears over the desktop in milliseconds",
  );
  await page.evaluate(() => {
    window.__qaSuppressLatency = true;
  });
  await page.waitForFunction(
    () =>
      document
        .querySelector(".remote-desktop-latency")
        ?.textContent.includes("等待响应"),
    undefined,
    { timeout: 14000 },
  );
  assert(
    true,
    "Missing telemetry expires the old RTT instead of showing a stale number",
  );
  await page.evaluate(() => {
    window.__qaSuppressLatency = false;
  });
  await page.waitForFunction(() =>
    /延迟 \d+ ms/.test(
      document.querySelector(".remote-desktop-latency")?.textContent || "",
    ),
  );
  assert(
    true,
    "Latency recovers when live telemetry resumes on the same connection",
  );
  await canvas.click({ position: { x: 100, y: 100 } });
  await page.keyboard.press("a");
  let after = await state();
  assert(
    after.keyEvents.length === before.keyEvents.length &&
      after.pointerEvents.length === before.pointerEvents.length,
    "Read-only desktop suppresses keyboard and pointer input",
  );
  await panel
    .getByRole("button", { name: "允许键鼠控制", exact: true })
    .click();
  await canvas.click({ position: { x: 120, y: 140 } });
  await page.keyboard.press("a");
  after = await waitState(
    (s) =>
      s.keyEvents.some((e) => e.key === 97) &&
      s.pointerEvents.some((e) => e.mask !== 0),
  );
  assert(
    true,
    "Control mode delivers keyboard and mouse events to native TCP VNC server",
  );
  assert(
    after.pointerEvents.some(
      (e) =>
        e.mask !== 0 && Math.abs(e.x - 240) <= 1 && Math.abs(e.y - 280) <= 1,
    ),
    "Pointer coordinates remain correct at 50% local display scale",
  );
  await panel
    .getByRole("combobox", { name: "网页接收显示比例" })
    .selectOption("fit");
  const draft = page.getByRole("textbox", { name: "消息内容", exact: true });
  await draft.fill("");
  await draft.pressSequentially("chat draft while desktop is open");
  assert(
    (await state()).keyEvents.length === after.keyEvents.length,
    "Typing in chat does not leak keystrokes to the remote desktop",
  );
  await page.screenshot({ path: output + "/desktop-chat-and-vnc.png" });
  const divider = page.getByRole("separator", {
    name: "远程桌面宽度",
    exact: true,
  });
  const width = Number(await divider.getAttribute("aria-valuenow"));
  await divider.focus();
  await page.keyboard.press("ArrowLeft");
  assert(
    Number(await divider.getAttribute("aria-valuenow")) === width + 12,
    "Desktop split divider supports keyboard resizing",
  );
  await panel
    .getByRole("button", { name: "全屏远程桌面", exact: true })
    .click();
  await page.waitForFunction(() =>
    document.fullscreenElement?.classList.contains("remote-desktop-panel"),
  );
  assert(true, "Remote pane enters fullscreen");
  assert(await latency.isVisible(), "Latency stays visible in fullscreen");
  await panel
    .getByRole("button", { name: "全屏远程桌面", exact: true })
    .click();
  await page.waitForFunction(() => !document.fullscreenElement);
  assert(true, "Remote pane exits fullscreen back to chat layout");
  await panel.getByRole("button", { name: "切回只读", exact: true }).click();
  assert(
    await panel
      .getByRole("button", { name: "允许键鼠控制", exact: true })
      .isVisible(),
    "Control can be revoked without disconnecting",
  );
  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({ path: output + "/mobile-connected.png" });
  const mobile = await panel.evaluate((el) => ({
    width: innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    panelWidth: el.getBoundingClientRect().width,
  }));
  assert(
    await latency.isVisible(),
    "Latency stays visible on a 375px mobile screen",
  );
  assert(
    mobile.documentWidth <= 375 && mobile.panelWidth <= 375,
    "375px mobile desktop panel fits without horizontal overflow",
  );
  await panel
    .getByRole("button", { name: "关闭远程桌面", exact: true })
    .click();
  await panel.waitFor({ state: "hidden" });
  await waitState((s) => s.active === 0);
  assert(
    await draft.isVisible(),
    "Closing mobile desktop returns to chat and closes native connection",
  );
  assert(
    (await draft.innerText()) === "chat draft while desktop is open",
    "Chat draft survives desktop open/close and viewport change",
  );
  const saved = await page.evaluate(() =>
    Object.fromEntries(
      Object.entries(localStorage).filter(([k]) => k.startsWith("acs-vnc:")),
    ),
  );
  assert(
    Object.values(saved).length === 1 &&
      Object.values(saved).every(
        (v) => !v.includes("vnc-test") && !v.includes("wrong-password"),
      ),
    "Only scoped connection/view preferences persist; passwords are not saved",
  );
  assert(
    Object.values(saved).some((s) => JSON.parse(s).quality === "smooth"),
    "The scoped quality preference survives closing the panel",
  );
  await page.getByRole("button", { name: "远程桌面", exact: true }).click();
  assert(
    !(await latency.isVisible()),
    "Reopened disconnected panel does not retain a latency reading",
  );
  assert(
    (await panel.getByLabel("VNC IP 地址", { exact: true }).inputValue()) ===
      "*****",
    "Reopening resets IP visibility instead of remembering a prior reveal",
  );
  await panel
    .getByRole("button", { name: "显示 IP 地址", exact: true })
    .click();
  assert(
    (await panel.getByRole("textbox", { name: "VNC IP 地址" }).inputValue()) ===
      "127.0.0.1",
    "Reopening remembers the runtime IP",
  );
  assert(
    (await panel.getByRole("spinbutton", { name: "VNC 端口" }).inputValue()) ===
      String(native.port),
    "Reopening remembers the runtime port",
  );
  await page.screenshot({ path: output + "/mobile-connection-form.png" });
  await panel
    .getByRole("button", { name: "关闭远程桌面", exact: true })
    .click();
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.request.post(controls, { data: { authMode: "ard" } });
  const beforeArd = await state();
  await page.getByRole("button", { name: "远程桌面", exact: true }).click();
  await panel.getByRole("button", { name: "连接电脑", exact: true }).click();
  await panel.getByLabel("认证用户名", { exact: true }).waitFor();
  assert(
    await page.evaluate(() => !!crypto.subtle),
    "Apple authentication runs with browser WebCrypto available",
  );
  await panel.getByLabel("认证用户名", { exact: true }).fill("vnc-user");
  await panel.getByLabel("认证密码", { exact: true }).fill("wrong-password");
  await panel.getByRole("button", { name: "继续连接", exact: true }).click();
  await panel.getByRole("alert").filter({ hasText: "认证失败" }).waitFor();
  assert(
    (await state()).ardAuthenticated === beforeArd.ardAuthenticated,
    "Apple DH/AES authentication rejects an incorrect password",
  );
  await panel.getByText("连接凭据（可选）", { exact: true }).click();
  await panel.getByLabel("VNC 用户名", { exact: true }).fill("vnc-user");
  await panel.getByLabel("VNC 密码", { exact: true }).fill("vnc-test");
  await panel.getByRole("button", { name: "连接电脑", exact: true }).click();
  await panel
    .getByRole("button", { name: "允许键鼠控制", exact: true })
    .waitFor({ timeout: 20000 });
  await page.waitForFunction(() => {
    const c = document.querySelector('canvas[aria-label="远程桌面画面"]');
    return (
      c &&
      c.width === 960 &&
      c.height === 600 &&
      c.getContext("2d").getImageData(40, 80, 1, 1).data[3] === 255
    );
  });
  assert(
    (await state()).ardAuthenticated === beforeArd.ardAuthenticated + 1,
    "Apple DH/MD5/AES credentials are verified by the TCP server and desktop pixels render",
  );
  await page.screenshot({ path: output + "/apple-authenticated.png" });
  if (base.startsWith("https:"))
    assert(
      (await page.evaluate(() => isSecureContext)) &&
        vncStreams.length >= 4 &&
        vncStreams.every((url) => url.startsWith("wss:")),
      "Trusted HTTPS serves a secure context and all VNC streams use WSS",
    );
  await panel
    .getByRole("button", { name: "关闭远程桌面", exact: true })
    .click();
  await waitState((s) => s.active === 0);

  await page.request.post(controls, {
    data: { authMode: "vnc", resizeMode: "accept" },
  });
  await page.getByRole("button", { name: "远程桌面", exact: true }).click();
  await panel.getByText("连接凭据（可选）", { exact: true }).click();
  await panel.getByLabel("VNC 密码", { exact: true }).fill("vnc-test");
  await panel.getByRole("button", { name: "连接电脑", exact: true }).click();
  await panel
    .getByRole("button", { name: "允许键鼠控制", exact: true })
    .waitFor();
  await panel.getByRole("button", { name: "画面设置", exact: true }).click();
  assert(
    await panel
      .getByRole("button", { name: "应用分辨率", exact: true })
      .isDisabled(),
    "Even a capable server cannot be resized from read-only mode",
  );
  await panel
    .getByRole("button", { name: "允许键鼠控制", exact: true })
    .click();
  await panel
    .getByRole("combobox", { name: "远端发送分辨率" })
    .selectOption("960x540");
  await panel.getByRole("button", { name: "应用分辨率", exact: true }).click();
  await panel
    .getByText("远端已确认，实际接收 960×540。", { exact: true })
    .waitFor();
  await page.waitForFunction(() => {
    const c = document.querySelector('canvas[aria-label="远程桌面画面"]');
    return (
      c.width === 960 &&
      c.height === 540 &&
      c.getContext("2d").getImageData(40, 80, 1, 1).data[3] === 255
    );
  });
  const resized = await state();
  assert(
    resized.resizeRequests.at(-1).width === 960 &&
      resized.resizeRequests.at(-1).height === 540 &&
      resized.frames.at(-1).bytes === 960 * 540 * 4,
    "A real SetDesktopSize request changes the native framebuffer and reduces transmitted raw pixels",
  );
  await page.screenshot({ path: output + "/resolution-confirmed.png" });
  const resizeCount = resized.resizeRequests.length;
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForFunction(() => document.documentElement.scrollWidth <= 375);
  assert(
    (await state()).resizeRequests.length === resizeCount,
    "Window/mobile resizing never changes the explicit remote resolution preset",
  );
  assert(
    await panel.getByRole("combobox", { name: "远端发送分辨率" }).isVisible(),
    "Resolution and quality settings remain usable on mobile",
  );
  await page.screenshot({ path: output + "/mobile-resolution-settings.png" });
  await page.request.post(controls, { data: { resizeMode: "reject" } });
  await panel
    .getByRole("combobox", { name: "远端发送分辨率" })
    .selectOption("1280x720");
  await panel.getByRole("button", { name: "应用分辨率", exact: true }).click();
  await panel
    .getByText("远端拒绝调整，实际接收仍为 960×540。", { exact: true })
    .waitFor();
  assert(
    (await canvas.evaluate((c) => [c.width, c.height])).join("x") === "960x540",
    "A rejected server resize keeps the actual framebuffer and reports failure",
  );
  await page.request.post(controls, { data: { resizeMode: "silent" } });
  await panel.getByRole("button", { name: "应用分辨率", exact: true }).click();
  await panel
    .getByText(
      "远端尚未确认，请等待响应或重新连接；实际接收尺寸以下方数值为准。",
      { exact: true },
    )
    .waitFor({ timeout: 34000 });
  assert(
    (await panel
      .getByRole("button", { name: "等待确认…", exact: true })
      .isDisabled()) &&
      (await canvas.evaluate((c) => [c.width, c.height])).join("x") ===
        "960x540",
    "An unanswered resize times out visibly without claiming success or stacking requests",
  );
  await panel
    .getByRole("button", { name: "关闭远程桌面", exact: true })
    .click();
  await waitState((s) => s.active === 0);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.request.post(controls, {
    data: { authMode: "ard", resizeMode: "unsupported" },
  });

  await page.request.post(controls, {
    data: { authMode: "vnc", resizeMode: "unsupported" },
  });
  await page.goto(base + "/#/chat/groups/77777777-7777-4777-8777-777777777777");
  await page.getByRole("button", { name: "远程桌面", exact: true }).click();
  const member = panel.getByRole("combobox", {
    name: "群成员电脑",
    exact: true,
  });
  await member.waitFor();
  assert(
    (await member.inputValue()) === "33333333-3333-4333-8333-333333333333" &&
      (await member.locator("option").count()) === 2,
    "Group VNC defaults to the captain and lists only members with a runtime",
  );
  assert(
    (await panel.getByLabel("VNC IP 地址", { exact: true }).inputValue()) ===
      "*****",
    "Group VNC reuses the runtime-scoped IP while keeping it masked",
  );
  await panel.getByRole("button", { name: "连接电脑", exact: true }).click();
  await panel.getByLabel("认证密码", { exact: true }).waitFor();
  await panel.getByLabel("认证密码", { exact: true }).fill("vnc-test");
  await panel.getByRole("button", { name: "继续连接", exact: true }).click();
  await panel
    .getByRole("button", { name: "允许键鼠控制", exact: true })
    .waitFor();
  assert(
    (await address.textContent()).includes("*****"),
    "Group native VNC connection keeps the address masked",
  );
  const groupCanvas = await panel
    .getByLabel("远程桌面画面", { exact: true })
    .elementHandle();
  await member.selectOption("66666666-6666-4666-8666-666666666666");
  const secondPanel = page.getByRole("complementary", {
    name: "VNC 第二助手的远程桌面",
    exact: true,
  });
  await secondPanel.waitFor();
  await waitState((s) => s.active === 1);
  assert(
    (await secondPanel
      .getByLabel("VNC IP 地址", { exact: true })
      .inputValue()) === "",
    "Switching group members retains the previous connection and isolates the other runtime's address",
  );
  await secondPanel
    .getByRole("button", { name: "显示 IP 地址", exact: true })
    .click();
  await secondPanel
    .getByLabel("VNC IP 地址", { exact: true })
    .fill("127.0.0.1");
  await secondPanel
    .getByLabel("VNC 端口", { exact: true })
    .fill(String(native.port));
  await secondPanel
    .getByRole("button", { name: "连接电脑", exact: true })
    .click();
  await secondPanel.getByLabel("认证密码", { exact: true }).waitFor();
  await secondPanel.getByLabel("认证密码", { exact: true }).fill("vnc-test");
  await secondPanel
    .getByRole("button", { name: "继续连接", exact: true })
    .click();
  await secondPanel
    .getByRole("button", { name: "允许键鼠控制", exact: true })
    .waitFor();
  assert(
    (
      await secondPanel.getByLabel("VNC 地址", { exact: true }).textContent()
    ).includes("*****"),
    "The second group member connects using its own authorized binding and remasks the IP",
  );
  const groupConnections = await state();
  const secondCanvas = await secondPanel
    .getByLabel("远程桌面画面", { exact: true })
    .elementHandle();
  await navigate("/chat/sessions/22222222-2222-4222-8222-222222222222");
  await secondPanel.waitFor({ state: "hidden" });
  await navigate("/chat/groups/77777777-7777-4777-8777-777777777777");
  await secondPanel.waitFor();
  assert(
    await secondCanvas.evaluate((node) => node.isConnected),
    "Returning to a group restores its selected member's existing desktop",
  );
  await secondPanel
    .getByRole("combobox", { name: "群成员电脑", exact: true })
    .selectOption("33333333-3333-4333-8333-333333333333");
  await panel
    .getByRole("button", { name: "允许键鼠控制", exact: true })
    .waitFor();
  assert(
    await groupCanvas.evaluate(
      (node) => node.isConnected && node.width === 960,
    ),
    "Switching back to a group member restores its original decoded framebuffer",
  );
  const groupRestored = await state();
  assert(
    groupRestored.connections === groupConnections.connections &&
      groupRestored.authenticated === groupConnections.authenticated &&
      groupRestored.active === 2,
    "Group navigation and member switching reuse both authenticated native connections without reconnecting",
  );
  await member.selectOption("66666666-6666-4666-8666-666666666666");
  await secondPanel.waitFor();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({ path: output + "/mobile-group-vnc-masked.png" });
  assert(
    (await secondPanel.isVisible()) &&
      !(await page.locator(".issue-group-room").isVisible()),
    "Mobile group VNC displays the desktop without squeezing the group conversation",
  );
  await secondPanel
    .getByRole("button", { name: "关闭远程桌面", exact: true })
    .click();
  await waitState((s) => s.active === 0);
  assert(
    (await page.locator(".issue-group-room").isVisible()) &&
      (await page
        .getByRole("button", { name: "远程桌面", exact: true })
        .isVisible()),
    "Closing mobile group VNC returns to the group and preserves its VNC entry",
  );
  await page.getByRole("button", { name: "远程桌面", exact: true }).click();
  await secondPanel.waitFor();
  assert(
    (await secondPanel
      .getByLabel("VNC IP 地址", { exact: true })
      .inputValue()) === "*****",
    "Reopening a group member's desktop restores the masked address",
  );
  await secondPanel
    .getByRole("button", { name: "关闭远程桌面", exact: true })
    .click();
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.getByRole("button", { name: "远程桌面", exact: true }).click();
  await secondPanel
    .getByRole("button", { name: "连接电脑", exact: true })
    .click();
  await secondPanel.getByLabel("认证密码", { exact: true }).fill("vnc-test");
  await secondPanel
    .getByRole("button", { name: "继续连接", exact: true })
    .click();
  await secondPanel
    .getByRole("button", { name: "允许键鼠控制", exact: true })
    .waitFor();
  await navigate("/agents");
  await secondPanel.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "账户与工作区", exact: true }).click();
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await page
    .getByRole("heading", { name: "连接你的 Multica", exact: true })
    .waitFor();
  await waitState((s) => s.active === 0);
  assert(
    (await page.locator(".remote-desktop-host").count()) === 0,
    "Logging out from another module disconnects and removes all retained desktop clients",
  );
  await page.request.post(controls, { data: { authMode: "ard" } });

  await page.goto("http://vnc-fixture.test:4485/");
  await page.getByRole("button", { name: "访问令牌", exact: true }).click();
  await page
    .getByPlaceholder("在 Multica 个人设置中创建")
    .fill("mul_vnc_fixture");
  await page.getByRole("button", { name: "登录并继续", exact: true }).click();
  await page.getByRole("heading", { name: "聊天", exact: true }).waitFor();
  await page.goto(
    "http://vnc-fixture.test:4485/#/chat/sessions/22222222-2222-4222-8222-222222222222",
  );
  await page.getByRole("button", { name: "远程桌面", exact: true }).click();
  await panel
    .getByRole("button", { name: "显示 IP 地址", exact: true })
    .click();
  await panel.getByRole("textbox", { name: "VNC IP 地址" }).fill("127.0.0.1");
  await panel
    .getByRole("spinbutton", { name: "VNC 端口" })
    .fill(String(native.port));
  assert(
    !(await page.evaluate(() => isSecureContext || !!crypto.subtle)),
    "HTTP regression uses a genuinely insecure non-loopback origin",
  );
  await panel.getByRole("button", { name: "连接电脑", exact: true }).click();
  await panel
    .getByRole("alert")
    .filter({ hasText: "认证需要 HTTPS" })
    .waitFor();
  await waitState((s) => s.active === 0);
  assert(
    !(await panel.getByLabel("认证用户名", { exact: true }).isVisible()),
    "HTTP Apple challenge fails promptly with HTTPS guidance and closes the native connection",
  );
  await panel.getByText("连接凭据（可选）", { exact: true }).click();
  await panel.getByLabel("VNC 用户名", { exact: true }).fill("vnc-user");
  await panel.getByLabel("VNC 密码", { exact: true }).fill("vnc-test");
  const beforeBlocked = await state();
  const requests = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/app/vnc/sessions")) requests.push(r.url());
  });
  await panel.getByRole("button", { name: "连接电脑", exact: true }).click();
  await panel
    .getByRole("alert")
    .filter({ hasText: "认证需要 HTTPS" })
    .waitFor();
  assert(
    requests.length === 0 &&
      (await state()).connections === beforeBlocked.connections,
    "Prefilled username credentials on HTTP never start a VNC connection",
  );
  await page.screenshot({ path: output + "/http-https-guidance.png" });
  await panel
    .getByRole("button", { name: "关闭远程桌面", exact: true })
    .click();
  assert(
    errors.length === 0,
    "No browser JavaScript exceptions during VNC flow",
  );
  return { results, frame, mobile, pageErrors: errors };
};
