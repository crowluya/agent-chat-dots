import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { en } from "../src/locales/en.ts";
import { zhCN } from "../src/locales/zh-CN.ts";
import {
  getLocale,
  setLocale,
  resolveLocale,
  subscribeLocale,
  t,
  localizedRecord,
  translateError,
} from "../src/i18n.ts";
import { statusText, dateLabel } from "../src/api.ts";
import { formatTokenCount } from "../src/token-count-format.ts";

test("language detection honors explicit preference and falls back safely", () => {
  assert.equal(resolveLocale("zh-CN", ["en-US"]), "zh-CN");
  assert.equal(resolveLocale("en", ["zh-CN"]), "en");
  assert.equal(resolveLocale(null, ["fr-FR", "en-GB"]), "en");
  assert.equal(resolveLocale(null, ["fr-FR", "zh-TW"]), "zh-CN");
  assert.equal(resolveLocale("invalid", ["fr"]), "zh-CN");
});
test("switching notifies subscribers and translates statuses, plurals and safe interpolation", () => {
  let calls = 0;
  const unsubscribe = subscribeLocale(() => calls++);
  try {
    setLocale("en");
    assert.equal(getLocale(), "en");
    assert.equal(statusText.blocked, "Blocked");
    assert.equal(t("{0} 台在线", [1]), "1 runtime online");
    assert.equal(t("{0} 台在线", [2]), "2 runtimes online");
    assert.equal(
      t("预览{0}", ["<img onerror=alert(1)>"]),
      "Preview <img onerror=alert(1)>",
    );
    assert.equal(t("not a translation key"), "not a translation key");
    assert.equal(t("constructor"), "constructor");
    assert.equal(t("__proto__"), "__proto__");
    assert.equal(formatTokenCount(1_200_000_000), "1.20B");
    assert.equal(formatTokenCount(1_200_000_000, "exact"), "1,200,000,000");
    assert.equal(formatTokenCount(1_200_000_000, "chinese"), "12亿");
    assert.ok(dateLabel("2026-10-21T12:34:00Z", true));
    assert.match(translateError("未识别的上游错误"), /Original error details/);
    setLocale("zh-CN");
    assert.equal(statusText.blocked, "受阻");
    assert.equal(localizedRecord({ state: "思考中" }).state, "思考中");
    assert.equal(
      t("Connection failed. Check your network and try again."),
      "连接失败，请检查网络后重试。",
    );
    assert.equal(calls, 2);
  } finally {
    unsubscribe();
    setLocale("zh-CN");
  }
});
test("all application translation calls have matching bilingual resources and placeholders", () => {
  const placeholders = (text: string) =>
    [...text.matchAll(/\{\d+\}/g)].map((m) => m[0]).sort();
  for (const [key, value] of Object.entries(en)) {
    assert.equal(typeof zhCN[key as keyof typeof zhCN], "string");
    for (const translated of typeof value === "string"
      ? [value]
      : [value.one, value.other])
      assert.deepEqual(placeholders(translated), placeholders(key), key);
  }
  for (const file of fs.readdirSync("src").filter((f) => /\.tsx?$/.test(f))) {
    const source = ts.createSourceFile(
      file,
      fs.readFileSync("src/" + file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    function walk(node: ts.Node) {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        ["t", "translate"].includes(node.expression.text)
      ) {
        const key = node.arguments[0];
        if (key && ts.isStringLiteral(key) && /\p{Script=Han}/u.test(key.text))
          assert.ok(en[key.text], `${file}: ${key.text}`);
      }
      ts.forEachChild(node, walk);
    }
    walk(source);
  }
});
