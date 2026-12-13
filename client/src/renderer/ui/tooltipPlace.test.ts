import assert from "node:assert/strict";
import { test } from "node:test";

import { EDGE, GAP, placeTip } from "./tooltipPlace.ts";

const view = { width: 1000, height: 800 };
const tip = { width: 100, height: 24 };

test("a tooltip sits under what it names, centred on it", () => {
  assert.deepEqual(placeTip({ left: 400, top: 100, width: 40, height: 20 }, tip, view), { left: 370, top: 120 + GAP, side: "below" });
});

test("with no room below, it goes above", () => {
  const placed = placeTip({ left: 400, top: 770, width: 40, height: 20 }, tip, view);
  assert.equal(placed.side, "above");
  assert.equal(placed.top, 770 - GAP - tip.height);
});

test("it slides along rather than cross a window edge", () => {
  assert.equal(placeTip({ left: 0, top: 100, width: 20, height: 20 }, tip, view).left, EDGE);
  assert.equal(placeTip({ left: 990, top: 100, width: 10, height: 20 }, tip, view).left, view.width - EDGE - tip.width);
});

test("with room on neither side, it stays below and inside the window", () => {
  const placed = placeTip({ left: 400, top: 0, width: 40, height: 20 }, { width: 100, height: 790 }, view);
  assert.equal(placed.side, "below");
  assert.equal(placed.top, EDGE);
});
