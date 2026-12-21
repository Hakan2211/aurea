import assert from "node:assert/strict";
import test from "node:test";
import { falImageEstimate } from "./falImage.js";

const usd = (s: string) => Number(s.replace(/[^\d.]/g, ""));
const low = (refs: number, w?: number, h?: number) => usd(falImageEstimate("low", 1, w, h, "gpt-image-2.6-sunburst", refs));

test("a GPT Image 2.6 edit is priced with its references", () => {
  // the user's fal receipt of 2026-12-21: one reference, low, $0.0245
  assert.ok(Math.abs(low(1, 1456, 816) - 0.0245) < 0.003, `${low(1, 1456, 816)}`);
  assert.ok(low(1) >= 0.0245, "never quotes less than the receipt");
  assert.ok(Math.abs(low(5) - low(1) - 0.024) < 0.0015);
});

test("the size steps follow fal's table", () => {
  assert.ok(Math.abs(low(0, 2560, 1440) - 0.0258) < 0.003);
  assert.ok(Math.abs(low(0, 3840, 2160) - 0.0467) < 0.003);
});
