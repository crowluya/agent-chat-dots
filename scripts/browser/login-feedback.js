// npm run build && node scripts/browser/chat-navigation-fixture.mjs
// playwright-cli run-code --filename=scripts/browser/login-feedback.js
async (browserPage) => {
  const origin = "http://127.0.0.1:4485";
  const alpha = "alpha@example.invalid";
  const beta = "beta@example.invalid";
  const results = [];
  for (const width of [390, 1440]) {
    const mobile = width === 390;
    const context = await browserPage
      .context()
      .browser()
      .newContext({
        viewport: { width, height: mobile ? 844 : 900 },
        isMobile: mobile,
        hasTouch: mobile,
        locale: "zh-CN",
      });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      const received = [];
      const check = (ok, message) => {
        if (!ok) throw Error(width + ": " + message);
      };
      let configs = 0;
      let pending;
      await page.route("**/*", async (route) => {
        const request = route.request();
        if (!request.url().startsWith(origin + "/")) return route.abort();
        const path = request.url().slice(origin.length).split("?")[0];
        if (["/app/session", "/app/management/session"].includes(path))
          return route.fulfill({ status: 401, json: { error: "请登录" } });
        if (path === "/app/config") {
          if (++configs === 1)
            return route.fulfill({
              status: 503,
              json: { error: "模拟暂时不可用" },
            });
          return route.fulfill({
            json: {
              server: "demo.example.invalid",
              login: {
                title: "登录 Multica",
                emailCode: true,
                tokenLabel: "访问令牌",
                tokenPlaceholder: "输入访问令牌",
                tokenHelp: "请使用当前服务签发的个人令牌。",
              },
            },
          });
        }
        if (path === "/app/login/send-code") {
          received.push(request.postDataJSON().email);
          return route.fulfill(await pending);
        }
        return request.method() === "GET" && !path.startsWith("/app/")
          ? route.continue()
          : route.abort();
      });
      await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
      await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
      await page.goto(origin + "/#/chat");
      await page.getByRole("button", { name: "重试", exact: true }).click();
      const form = page.locator(".login-card");
      const email = form.locator("input[type=email]");
      const code = form.locator(".code-input input");
      const send = form.locator(".code-input button");
      const status = form.getByRole("status");
      const alert = form.getByRole("alert");
      const tabs = form.locator(".login-tabs button");
      async function start(address) {
        await email.fill(address);
        const count = received.length;
        let resolve;
        pending = new Promise((done) => {
          resolve = done;
        });
        const request = page.waitForRequest("**/app/login/send-code");
        await send.click();
        await request;
        check(await send.isDisabled(), "duplicate send enabled");
        return async (success) => {
          resolve(
            success
              ? { json: {} }
              : { status: 400, json: { error: "模拟邮箱发码失败" } },
          );
          // Wait for React to finish processing both success and failure.
          await form.locator("button[type=submit]:enabled").waitFor();
          check(
            received.length === count + 1 && received[count] === address,
            "unexpected delivery address or duplicate request",
          );
        };
      }
      const success = await start(alpha);
      await email.fill(beta);
      await success(true);
      check(
        (await email.inputValue()) === beta &&
          (await send.isEnabled()) &&
          (await send.innerText()) === "发送验证码" &&
          (await status.isHidden()) &&
          (await alert.isHidden()),
        "late success leaked to another address",
      );
      const failure = await start(beta);
      await tabs.last().click();
      await failure(false);
      check(
        (await form.locator("input[type=password]").isVisible()) &&
          (await status.isHidden()) &&
          (await alert.isHidden()),
        "late error leaked to token form",
      );
      await tabs.first().click();
      check(
        (await alert.isHidden()) && (await send.isEnabled()),
        "failed request blocked retry",
      );
      const changed = await start(beta);
      await email.fill(alpha);
      await email.fill(beta);
      await changed(false);
      check(
        (await alert.isHidden()) && (await send.isEnabled()),
        "old error resurfaced after switching back",
      );
      const retry = await start(beta);
      await retry(false);
      check(
        (await alert.innerText()).includes("模拟邮箱发码失败") &&
          (await send.isEnabled()),
        "current error missing or retry disabled",
      );
      await page.clock.fastForward(10000);
      const normal = await start(beta);
      await normal(true);
      check(
        (await status.innerText()).includes("验证码已发送") &&
          (await alert.isHidden()) &&
          (await send.isDisabled()) &&
          (await send.innerText()) === "60s",
        "normal send feedback or cooldown missing",
      );
      await code.fill("123456");
      await email.fill(alpha);
      check(
        (await code.inputValue()) === "" &&
          (await send.isDisabled()) &&
          (await send.innerText()) === "50s" &&
          (await status.isVisible()),
        "code retained or original cooldown lost",
      );
      await email.fill(beta);
      await page.clock.fastForward(30000);
      await send.filter({ hasText: "30s" }).waitFor();
      check(
        (await send.isDisabled()) && (await send.innerText()) === "30s",
        "cooldown lost after changing addresses",
      );
      await page.clock.fastForward(29000);
      await send.filter({ hasText: /^1s$/ }).waitFor();
      check(
        (await send.isDisabled()) && (await send.innerText()) === "1s",
        "cooldown released early",
      );
      await page.clock.fastForward(1000);
      await form.locator(".code-input button:enabled").waitFor();
      check(
        (await send.innerText()) === "发送验证码" &&
          configs === 2 &&
          received.length === 5,
        "unexpected requests or cooldown not released",
      );
      results.push({ width, configs, received });
    } finally {
      await context.close();
    }
  }
  return results;
}
