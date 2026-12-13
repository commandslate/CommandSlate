import assert from "node:assert/strict";
import { test } from "node:test";

import { CASCADE, clampInto, placePopped, reachable } from "./poppedPlacement.ts";

const screen = { x: 0, y: 25, width: 1920, height: 1055 };
const size = { width: 520, height: 760 };

test("a window opens where it was last left, while that is still on a screen", () => {
  const saved = { x: 300, y: 200, width: 600, height: 700 };
  assert.deepEqual(placePopped({ size, saved, open: 0, screens: [screen] }), saved);
});

test("a window last left on a screen that is gone opens as if new", () => {
  const saved = { x: 3000, y: 200, width: 600, height: 700 };
  const beside = { x: 100, y: 100, width: 1000, height: 800 };
  assert.deepEqual(placePopped({ size, saved, beside, open: 0, screens: [screen] }), { x: 1112, y: 100, ...size });
});

test("a window dragged out opens with the pointer in its title bar", () => {
  assert.deepEqual(placePopped({ size, at: { x: 1500, y: 300 }, open: 0, screens: [screen] }), { x: 1240, y: 282, ...size });
});

test("a window dragged to a screen's edge stays whole on that screen", () => {
  const placed = placePopped({ size, at: { x: 1910, y: 1000 }, open: 0, screens: [screen] });
  assert.deepEqual(placed, { x: 1400, y: 320, ...size });
});

test("a new window opens beside the workspace window, to its right first, then its left", () => {
  const right = { x: 100, y: 100, width: 1000, height: 800 };
  assert.deepEqual(placePopped({ size, beside: right, open: 0, screens: [screen] }), { x: 1112, y: 100, ...size });
  const left = { x: 800, y: 100, width: 1000, height: 800 };
  assert.deepEqual(placePopped({ size, beside: left, open: 0, screens: [screen] }), { x: 268, y: 100, ...size });
});

test("with no room beside it, a new window overlaps the workspace window's right side", () => {
  const full = { x: 0, y: 25, width: 1920, height: 1055 };
  const placed = placePopped({ size, beside: full, open: 0, screens: [screen] });
  assert.equal(placed.x, 1920 - 520 - 2 * CASCADE);
  assert.equal(placed.y, 25 + 2 * CASCADE);
});

test("each further window steps down so none hides another", () => {
  const beside = { x: 100, y: 100, width: 1000, height: 800 };
  const first = placePopped({ size, beside, open: 0, screens: [screen] });
  const second = placePopped({ size, beside, open: 1, screens: [screen] });
  assert.equal(second.y - first.y, CASCADE);
});

test("a window larger than the screen is shrunk to it", () => {
  assert.deepEqual(clampInto({ x: -50, y: 0, width: 3000, height: 2000 }, screen), screen);
});

test("a window's title bar must be on a screen to grab it", () => {
  assert.equal(reachable({ x: 100, y: 100, width: 500, height: 500 }, [screen]), true);
  assert.equal(reachable({ x: 100, y: 1060, width: 500, height: 500 }, [screen]), false);
  assert.equal(reachable({ x: 1900, y: 100, width: 500, height: 500 }, [screen]), false);
  assert.equal(reachable({ x: 100, y: 0, width: 500, height: 500 }, [screen]), false);
});
