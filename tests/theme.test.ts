import test from "node:test";
import assert from "node:assert/strict";

test("appearance restores per account and follows system changes only in system mode", async () => {
  const storage = new Map([
    ["acs-theme:last", "whatsapp"],
    ["acs-color-mode:last", "dark"],
  ]);
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const originalDocument = Object.getOwnPropertyDescriptor(
    globalThis,
    "document",
  );
  const dataset: Record<string, string> = {};
  let themeColor: string | undefined;
  let mediaChange: (() => void) | undefined;
  const systemPreference = {
    matches: false,
    addEventListener(type: string, listener: () => void) {
      assert.equal(type, "change");
      mediaChange = listener;
    },
  };
  const setSystemDark = (matches: boolean) => {
    systemPreference.matches = matches;
    mediaChange?.();
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      matchMedia: (query: string) => {
        assert.equal(query, "(prefers-color-scheme: dark)");
        return systemPreference;
      },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    },
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      documentElement: { dataset },
      querySelector: () => ({
        setAttribute: (_name: string, value: string) => (themeColor = value),
      }),
    },
  });
  try {
    const {
      getColorMode,
      getTheme,
      initializeAppearance,
      loadUserTheme,
      setColorMode,
      setTheme,
      subscribeTheme,
    } = await import("../src/theme.ts");
    initializeAppearance();
    assert.equal(getTheme(), "whatsapp"); // Login may use the last choice.
    assert.equal(getColorMode(), "dark");
    assert.equal(dataset.colorMode, "dark");
    assert.equal(themeColor, "#161a1d");
    let notifications = 0;
    const unsubscribe = subscribeTheme(() => notifications++);
    setTheme("qq", "alice");
    setColorMode("dark", "alice");
    setSystemDark(true);
    setSystemDark(false);
    assert.equal(dataset.colorMode, "dark");
    assert.equal(loadUserTheme("bob"), "wechat");
    assert.equal(dataset.theme, "wechat");
    assert.equal(getColorMode(), "system");
    assert.equal(dataset.colorMode, "light");
    assert.equal(themeColor, "#edf2f7");
    assert.equal(storage.has("acs-theme:bob"), false);
    assert.equal(storage.has("acs-color-mode:bob"), false);
    assert.equal(storage.get("acs-color-mode:last"), "system");
    setSystemDark(true);
    assert.equal(dataset.colorMode, "dark");
    setTheme("whatsapp", "bob");
    setColorMode("light", "bob");
    assert.equal(dataset.colorMode, "light");
    assert.equal(loadUserTheme("alice"), "qq");
    assert.equal(dataset.colorMode, "dark");
    assert.equal(loadUserTheme("bob"), "whatsapp");
    assert.equal(dataset.colorMode, "light");
    storage.set("acs-theme:broken", "invalid");
    storage.set("acs-color-mode:broken", "invalid");
    assert.equal(loadUserTheme("broken"), "wechat");
    assert.equal(getColorMode(), "system");
    assert.equal(dataset.colorMode, "dark");
    setSystemDark(false);
    assert.equal(dataset.colorMode, "light");
    assert.equal(notifications, 8);
    unsubscribe();
    // Browser storage can be denied; theme switching must remain usable.
    Object.defineProperty(window, "localStorage", {
      get() {
        throw Error("denied");
      },
    });
    assert.doesNotThrow(() => setTheme("qq", "alice"));
    assert.doesNotThrow(() => setColorMode("dark", "alice"));
    assert.equal(getTheme(), "qq");
    assert.equal(dataset.colorMode, "dark");
    assert.equal(loadUserTheme("other"), "wechat");
    assert.equal(dataset.colorMode, "light");
  } finally {
    if (originalWindow)
      Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
    if (originalDocument)
      Object.defineProperty(globalThis, "document", originalDocument);
    else Reflect.deleteProperty(globalThis, "document");
  }
});
