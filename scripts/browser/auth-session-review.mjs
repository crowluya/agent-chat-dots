// Run after the synthetic email sign-in on auth-session-fixture.mjs.
export async function verifyAuthSession({ page, output, screenshot }) {
  const checks = [];
  const check = (ok, label) => {
    if (!ok) throw Error(label);
    checks.push(label);
    console.log("PASS", label);
  };
  const control = async (q = "") =>
    (await fetch("http://127.0.0.1:4487/__qa/auth?" + q)).json();
  const session = async () => {
    const r = await page.fetch("/app/session");
    return {
      status: r.status,
      value: r.status === 200 ? JSON.parse(r.body) : null,
    };
  };
  const app = () => page.waitForSelector(".app-shell");
  const initial = await session(),
    initialState = await control();
  check(
    initial.status === 200 && initialState.logins === 1,
    "email verification signs into the real gateway once",
  );
  check(
    await page.evaluate(() => !document.cookie.includes("agent_chat_session")),
    "the authenticated cookie is HttpOnly and unavailable to page JavaScript",
  );
  check(
    initialState.encrypted,
    "upstream credentials are encrypted in the server-side session file",
  );
  await page.reload();
  await app();
  check(
    (await session()).value.identity.generation ===
      initial.value.identity.generation,
    "refresh preserves the existing login generation without another email sign-in",
  );
  await control("restart=1");
  await page.reload();
  await app();
  check(
    (await session()).value.identity.generation ===
      initial.value.identity.generation && (await control()).logins === 1,
    "recreating the application server restores the same login from encrypted storage",
  );
  await control("resourceDenied=true");
  await page.click('button[aria-label="Refresh conversations"]');
  await page.waitForSelector("text=Could not load conversation");
  check(
    await page.evaluate(
      () =>
        !!document.querySelector(".app-shell") &&
        !document.querySelector(".login-page"),
    ),
    "a conversation resource 401 shows a resource failure instead of the login form",
  );
  check(
    (await session()).status === 200 && (await control()).logins === 1,
    "resource denial does not delete the application session or require email verification",
  );
  await control("resourceDenied=false&meUnavailable=true");
  await page.reload();
  await page.waitForSelector('.app-loading[role="alert"]');
  check(
    await page.evaluate(() => !document.querySelector(".login-page")),
    "a temporary upstream failure during bootstrap keeps session recovery on screen",
  );
  check(
    await page.evaluate(() =>
      document
        .querySelector(".app-loading")
        ?.textContent.includes("Retry connection"),
    ),
    "bootstrap failure offers connection retry instead of asking for an email code",
  );
  if (screenshot) await page.screenshot({ path: screenshot });
  await control("meUnavailable=false");
  await page.click('loc=role:button[name="Retry connection"]');
  await app();
  check(
    (await session()).value.identity.generation ===
      initial.value.identity.generation && (await control()).logins === 1,
    "retry after recovery restores the original login without reauthentication",
  );
  check(
    (await control()).renewals >= 2,
    "upstream email credentials renew during use without rotating the application login",
  );
  await control("revoked=true");
  await page.click('button[aria-label="Refresh conversations"]');
  await page.waitForSelector(".login-page form");
  check(
    (await session()).status === 401,
    "a genuinely invalid upstream credential still ends the application login",
  );
  await control("revoked=false&restart=1");
  await page.reload();
  await page.waitForSelector(".login-page form");
  check(
    (await session()).status === 401,
    "a revoked/deleted session cannot reappear after server restart",
  );
  await page.fill('.login-page input[type="email"]', "fixture@example.invalid");
  await page.fill(".code-input input", "123456");
  await page.click('loc=role:button[name="Sign in and continue"]');
  await app();
  check(
    (await session()).value.identity.generation !==
      initial.value.identity.generation,
    "a deliberate new login rotates the identity generation",
  );
  await page.click('button[aria-label="Account and workspace"]');
  await page.waitForSelector('loc=role:button[name="Sign out"]');
  await page.click('loc=role:button[name="Sign out"]');
  await page.waitForSelector(".login-page form");
  await control("restart=1");
  await page.reload();
  await page.waitForSelector(".login-page form");
  check(
    (await session()).status === 401,
    "explicit logout remains logged out after another application restart",
  );
  const result = {
    checks,
    state: await control(),
    method:
      "built app, real gateway/session encryption, synthetic native email identity and outages",
    independentQA: false,
    productionAuthenticatedReplay: false,
  };
  await (
    await import("node:fs/promises")
  ).writeFile(output, JSON.stringify(result, null, 2) + "\n");
  return result;
}
