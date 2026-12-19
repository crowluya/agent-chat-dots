import { test } from "node:test";
import assert from "node:assert/strict";
import { resultSummary } from "../src/result-summary.ts";

test("receipt preview picks the conclusion before a long report", () => {
  assert.equal(
    resultSummary(
      "# Build\n\n- earlier steps\n- details\n\n**结论**：已通过 `32` 项测试。",
    ),
    "结论：已通过 32 项测试。",
  );
  assert.equal(
    resultSummary("Retry\n\n**阻塞原因：** 等待权限"),
    "阻塞原因： 等待权限",
  );
});
test("preview excludes delivery references, mentions and fenced logs", () => {
  assert.equal(
    resultSummary(
      "# Title\n\n[@Bot](mention://agent/1) 修复 [首页](https://example.com)\n\n~~~\nlogs\n~~~\n\n![preview](attachment://abc)\n\n[report](/api/attachments/def/download)",
    ),
    "修复 首页",
  );
  assert.equal(resultSummary("![photo](attachment://abc)"), "");
  assert.equal(resultSummary("# Same title", "Same title"), "");
  assert.equal(
    resultSummary("- one\n- two\n- three\n- four"),
    "one · two · three",
  );
  assert.equal(resultSummary("🍎".repeat(190)), "🍎".repeat(179) + "…");
});
