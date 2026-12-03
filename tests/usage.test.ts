import { test } from "node:test";
import assert from "node:assert/strict";
import { usageCsv, usageRows } from "../src/usage.ts";
const agents = [
  "产品助手",
  "开发助手",
  "测试助手",
  "数据助手",
  "审查助手",
  "运维助手",
].map((name, i) => ({ name, id: String(i) }));
test("input and output partition every row across all time windows", () => {
  for (const range of ["7", "30", "90"]) {
    for (const row of usageRows(agents, range)) {
      assert.equal(row.input + row.output, row.total);
      assert.ok(row.input >= 0 && row.output >= 0);
    }
  }
});
test("CSV exports the selected range and identical displayed totals", () => {
  for (const range of ["7", "30", "90"]) {
    const rows = usageRows(agents, range);
    const lines = usageCsv(agents, range).split("\n").slice(1);
    assert.equal(lines.length, rows.length);
    rows.forEach((r, i) =>
      assert.ok(
        lines[i].endsWith(
          `,${r.total},${r.input},${r.output},${range},原型演示`,
        ),
      ),
    );
  }
});
test("user edited names remain one quoted field and cannot become spreadsheet formulas", () => {
  const csv = usageCsv(
    [{ id: "x", name: '=HYPERLINK("https://example.test")' }],
    "7",
  );
  assert.ok(csv.includes('"\'=HYPERLINK(""https://example.test"")"'));
  const complex = usageCsv([{ id: "y", name: '名字,含"引号"\n新行' }], "30");
  assert.ok(complex.includes('"名字,含""引号""\n新行"'));
});
