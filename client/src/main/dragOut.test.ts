import assert from "node:assert/strict";
import { test } from "node:test";

import { dragOutVerdict, OUTSIDE_FOR_MS, OUTSIDE_MARGIN } from "./dragOut.ts";

const own = { x: 100, y: 100, width: 1000, height: 800 };
const verdict = (cursor: { x: number; y: number } | undefined, others: { x: number; y: number; width: number; height: number }[] = [], outsideFor = 0, from = own) =>
  dragOutVerdict({ cursor, own: from, others, outsideFor });

test("a release inside the window does not pop out", () => {
  assert.deepEqual(verdict({ x: 500, y: 400 }), { pop: false });
  // Even when the page saw it outside for a long while: the pointer says otherwise.
  assert.deepEqual(verdict({ x: 500, y: 400 }, [], 2000), { pop: false });
});

test("a release on the edge or within the margin past it does not pop out", () => {
  assert.deepEqual(verdict({ x: 100, y: 400 }), { pop: false });
  assert.deepEqual(verdict({ x: 1100, y: 400 }), { pop: false });
  assert.deepEqual(verdict({ x: 100 - OUTSIDE_MARGIN, y: 400 }), { pop: false });
  assert.deepEqual(verdict({ x: 500, y: 900 + OUTSIDE_MARGIN - 1 }), { pop: false });
});

test("a release just past the margin pops out under the pointer", () => {
  assert.deepEqual(verdict({ x: 100 - OUTSIDE_MARGIN - 1, y: 400 }), { pop: true, at: { x: 100 - OUTSIDE_MARGIN - 1, y: 400 } });
  assert.deepEqual(verdict({ x: 1100 + OUTSIDE_MARGIN, y: 400 }), { pop: true, at: { x: 1100 + OUTSIDE_MARGIN, y: 400 } });
});

test("a release on another display pops out there", () => {
  assert.deepEqual(verdict({ x: 2500, y: 300 }), { pop: true, at: { x: 2500, y: 300 } });
});

test("a release on another of the app's own windows does not pop out", () => {
  const popped = { x: 1300, y: 100, width: 600, height: 700 };
  assert.deepEqual(verdict({ x: 1500, y: 300 }, [popped]), { pop: false });
  assert.deepEqual(verdict({ x: 1250, y: 300 }, [popped]), { pop: true, at: { x: 1250, y: 300 } });
});

test("negative coordinates: a display left of or above the primary", () => {
  const left = { x: -1600, y: -200, width: 1200, height: 900 };
  assert.deepEqual(verdict({ x: -1000, y: 0 }, [], 0, left), { pop: false });
  assert.deepEqual(verdict({ x: -300, y: 0 }, [], 0, left), { pop: true, at: { x: -300, y: 0 } });
  assert.deepEqual(verdict({ x: -1000, y: -220 }, [], 0, left), { pop: true, at: { x: -1000, y: -220 } });
});

test("scaled displays: fractional DIP bounds and points compare as they are", () => {
  const scaled = { x: 1440.5, y: 12.5, width: 853.33, height: 640.67 };
  assert.deepEqual(verdict({ x: 1442, y: 20 }, [], 0, scaled), { pop: false });
  assert.deepEqual(verdict({ x: 2303.5, y: 20 }, [], 0, scaled), { pop: true, at: { x: 2303.5, y: 20 } });
});

test("with no pointer position (Wayland) it takes a real time outside, and opens with no point", () => {
  assert.deepEqual(verdict(undefined, [], 0), { pop: false });
  assert.deepEqual(verdict(undefined, [], OUTSIDE_FOR_MS - 1), { pop: false });
  assert.deepEqual(verdict(undefined, [], OUTSIDE_FOR_MS), { pop: true });
  // A point that says nothing, or a window with no bounds, falls back the same way.
  assert.deepEqual(verdict({ x: NaN, y: 0 }, [], OUTSIDE_FOR_MS), { pop: true });
  assert.deepEqual(verdict({ x: 5000, y: 0 }, [], 0, { x: 0, y: 0, width: 0, height: 0 }), { pop: false });
});
