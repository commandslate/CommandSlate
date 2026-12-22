import assert from "node:assert/strict";
import { test } from "node:test";

import { Snow, cell, span } from "./snow.ts";

function sweep(duration: number) {
  const snow = new Snow();
  snow.depth.fill(7);
  snow.brush(0, 0);
  snow.brush(span / 2, duration);
  snow.release();
  return snow;
}

test("a slow sweep builds a larger bank than a flick, without skipping cells", () => {
  const slow = sweep(3000);
  const fast = sweep(100);
  for (const snow of [slow, fast]) {
    assert.ok(snow.depth.slice(0, span / cell / 2).every((depth) => depth === 0));
    assert.ok(snow.grains.length > 0);
    const packed = snow.depth.reduce((sum, depth) => sum + depth * cell, 0);
    const airborne = snow.grains.reduce((sum, grain) => sum + Math.PI * grain.radius ** 2, 0);
    assert.ok(Math.abs(packed + airborne - span * 7) < 0.001);
    for (let i = 0; i < 240; i++) snow.step();
    assert.equal(snow.grains.length, 0);
    assert.equal(snow.step(), false);
  }
  assert.ok(Math.max(...slow.depth) > Math.max(...fast.depth));
});

test("flakes accumulate where they land and respect the brush", () => {
  const snow = new Snow();
  snow.depth.fill(0);
  snow.startFall(400);
  snow.brush(200, 0);
  for (const flake of snow.flakes) {
    flake.x = 200;
    flake.y = 1;
  }
  snow.step(400);
  assert.ok(snow.depth.every((depth) => depth === 0));
  snow.release();
  snow.flakes[0].x = 200;
  snow.flakes[0].y = 0;
  snow.step(400);
  assert.ok(snow.depth[100] > 0);
  assert.equal(snow.depth[200], 0);
});
