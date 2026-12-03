import test from "node:test";
import assert from "node:assert/strict";
import { markdownFilePath } from "../src/file-browser-model.ts";
test("Markdown file navigation stays relative to the authorized root, including encoded traversal", () => {
  assert.equal(
    markdownFilePath("docs/readme.md", "../src/notes.md#section"),
    "src/notes.md",
  );
  assert.equal(
    markdownFilePath("README.md", "src/%E4%B8%AD%E6%96%87.md"),
    "src/中文.md",
  );
  for (const href of [
    "../../outside",
    "%2e%2e/%2e%2e/secret",
    "%2fetc/passwd",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "https://example.com/a",
    "//example.com/a",
    "C:/file",
    "bad%",
    "%5csecret",
    "#anchor",
  ])
    assert.equal(markdownFilePath("docs/readme.md", href), null, href);
});
