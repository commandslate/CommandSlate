import assert from "node:assert/strict";
import { test } from "node:test";

import { l10n } from "../../l10n.ts";
import { doneLatch, formatRemaining, nextTickMs, parseTarget, remainingMs, speakRemaining } from "./timer.ts";

test("a target is an ISO time or a number of milliseconds; anything else is none", () => {
  assert.equal(parseTarget("2026-12-09T10:00:00Z"), Date.UTC(2026, 11, 9, 10));
  assert.equal(parseTarget(" 2026-12-09T10:00:00+01:00 "), Date.UTC(2026, 11, 9, 9));
  assert.equal(parseTarget(1_000), 1_000);
  for (const bad of ["", "  ", "soon", Number.NaN, Infinity, null, undefined, {}, true]) assert.equal(parseTarget(bad), null, String(bad));
});

test("the time left never goes below zero", () => {
  assert.equal(remainingMs(10_000, 4_000), 6_000);
  assert.equal(remainingMs(10_000, 12_000), 0);
});

const SHORT = l10n.plugins.user.display.timerShort;
const SPOKEN = l10n.plugins.user.display.timerSpoken;
const S = 1_000;
const H = 3_600_000;
const D = 24 * H;
const Y = 365 * D;

test("under a day the clock counts whole seconds up, so it reads 0:00 only at the target", () => {
  const f = (ms: number) => formatRemaining(ms, SHORT);
  assert.equal(f(0), "0:00");
  assert.equal(f(-5_000), "0:00");
  assert.equal(f(1), "0:01");
  assert.equal(f(999), "0:01");
  assert.equal(f(1_000), "0:01");
  assert.equal(f(59_001), "1:00");
  assert.equal(f(62_000), "1:02");
  assert.equal(f(H), "1:00:00");
  assert.equal(f(3_723_000), "1:02:03");
  assert.equal(f(D - S), "23:59:59");
});

test("from a day on it shows only the two largest units", () => {
  const f = (ms: number) => formatRemaining(ms, SHORT);
  assert.equal(f(D), "1d");
  assert.equal(f(3 * D + 4 * H + 5 * 60_000 + 6 * S), "3d 4h");
  assert.equal(f(364 * D + 23 * H), "364d 23h");
  assert.equal(f(Y), "1y");
  assert.equal(f(72 * Y + D + 21 * H), "72y 1d");
  // The far-off story's 26320 days.
  assert.equal(f(26_320 * D + 21 * H), "72y 40d");
  // A part-second counts up into the units shown.
  assert.equal(f(D - 1), "1d");
});

test("the spoken duration names every non-zero unit", () => {
  const s = (ms: number) => speakRemaining(ms, SPOKEN);
  assert.equal(s(0), "0 seconds");
  assert.equal(s(1_000), "1 second");
  assert.equal(s(62_000), "1 minute, 2 seconds");
  assert.equal(s(H + 3 * S), "1 hour, 3 seconds");
  assert.equal(s(3 * D + 4 * H + 5 * 60_000 + 6 * S), "3 days, 4 hours, 5 minutes, 6 seconds");
  assert.equal(s(72 * Y + D), "72 years, 1 day");
});

test("the next tick lands on the next whole second left", () => {
  assert.equal(nextTickMs(5_250), 250);
  assert.equal(nextTickMs(5_000), 1_000);
  assert.equal(nextTickMs(1), 1);
  assert.equal(nextTickMs(0), 0);
});

test("the action fires once, on the first tick at or past a target seen ahead", () => {
  const latch = doneLatch();
  assert.equal(latch.tick(10_000, 1_000), false);
  assert.equal(latch.tick(10_000, 9_999), false);
  assert.equal(latch.tick(10_000, 10_000), true);
  assert.equal(latch.tick(10_000, 10_001), false);
  assert.equal(latch.tick(10_000, 50_000), false);
});

test("a target already past when first seen never fires", () => {
  const latch = doneLatch();
  assert.equal(latch.tick(10_000, 20_000), false);
  assert.equal(latch.tick(10_000, 21_000), false);
});

test("a new target is watched afresh, and an old one coming back does not fire twice", () => {
  const latch = doneLatch();
  latch.tick(10_000, 1_000);
  assert.equal(latch.tick(10_000, 10_500), true);
  assert.equal(latch.tick(30_000, 11_000), false);
  assert.equal(latch.tick(30_000, 30_000), true);
  // Back to a target now past: seen as already done.
  assert.equal(latch.tick(10_000, 31_000), false);
  assert.equal(latch.tick(10_000, 32_000), false);
});

test("no target never fires", () => {
  const latch = doneLatch();
  assert.equal(latch.tick(null, 0), false);
  assert.equal(latch.tick(null, 1e12), false);
});
