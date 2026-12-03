import test from "node:test";
import assert from "node:assert/strict";
import { formatTokenCount } from "../src/token-count-format.ts";

test("token units distinguish million, hundred million and billion", () => {
  assert.equal(formatTokenCount(1_250_000), "1.25M");
  assert.equal(formatTokenCount(1_200_000), "1.20M");
  assert.equal(formatTokenCount(2_000_000_000), "2.00B");
  assert.equal(formatTokenCount(12_345_678), "12.35M");
  assert.equal(formatTokenCount(100_000_000), "100.00M");
  assert.equal(formatTokenCount(1_200_000_000), "1.20B");
  assert.equal(formatTokenCount(1_250_000, "chinese"), "125万");
  assert.equal(formatTokenCount(100_000_000, "chinese"), "1亿");
  assert.equal(formatTokenCount(1_200_000_000, "chinese"), "12亿");
});
test("small, missing, signed and rounding-boundary token counts stay readable", () => {
  assert.equal(formatTokenCount(0), "0");
  assert.equal(formatTokenCount(999), "999");
  assert.equal(formatTokenCount(1000), "1K");
  assert.equal(formatTokenCount(999_999), "1.00M");
  assert.equal(formatTokenCount(999_999_999), "1.00B");
  assert.equal(formatTokenCount(99_999_999, "chinese"), "1亿");
  assert.equal(formatTokenCount(-1_250_000), "-1.25M");
  for (const missing of [null, NaN, Infinity])
    assert.equal(formatTokenCount(missing), "未上报");
  assert.equal(formatTokenCount(1_234_567_890, "exact"), "1,234,567,890");
});
