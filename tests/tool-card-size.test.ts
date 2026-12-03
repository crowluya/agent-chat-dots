import test from "node:test";
import assert from "node:assert/strict";
import { toolCardLimits } from "../src/tool-card-size.ts";

test("activity can fill the longest bubble across phone, drawer and desktop widths", () => {
  for (const gutter of [54, 78])
    for (const rowWidth of [180, 220, 280, 320, 420, 550, 760, 1280, 2400]) {
      const bounds = toolCardLimits(rowWidth, 900, gutter);
      const bubble = Math.min(rowWidth * 0.9, rowWidth - gutter);
      assert.equal(bounds.maxWidth, Math.floor(bubble), `width ${rowWidth}`);
      assert.ok(bounds.minWidth <= bounds.maxWidth);
      assert.equal(bounds.minWidth, Math.min(240, bounds.maxWidth));
      assert.ok(bounds.minWidth >= 0);
    }
});
test("short viewports and unavailable layout measurements keep valid drag bounds", () => {
  for (const width of [0, -1, NaN, Infinity, 320]) {
    for (const height of [0, -1, NaN, Infinity, 180, 812, 1600]) {
      const bounds = toolCardLimits(width, height);
      assert.ok(Number.isFinite(bounds.maxWidth));
      assert.ok(bounds.maxWidth >= bounds.minWidth);
      assert.ok(bounds.maxHeight >= bounds.minHeight);
      assert.ok(bounds.maxHeight <= 420);
    }
  }
});
