import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import { l10n } from "../../l10n.ts";
import { pluginsState } from "./plugins.ts";
import {
  BACKOFF_MS,
  frameAttached,
  frameFailed,
  frameHeard,
  frameStarting,
  frameStopped,
  HEALTHY_MS,
  HUNG_MS,
  LOAD_MS,
  PING_MS,
  resetWatchdog,
  restartPlugin,
  watchdogTick,
} from "./watchdog.ts";

const P = "issues";
const generation = () => pluginsState().generations[P] ?? 0;

/** What the host does when a restart lands: the old frame goes and a new one starts and loads. */
function remount(now: number, loads = true) {
  frameStopped(P);
  frameStarting(P, now);
  if (loads) frameAttached(P);
}

/** Ticks every PING_MS from [from] to [to]; the frame answers each ping when [answers]. */
function run(from: number, to: number, answers: boolean, pings: { n: number } = { n: 0 }): number {
  let now = from;
  for (; now <= to; now += PING_MS) {
    watchdogTick(now, () => (pings.n++, true));
    // Its pong comes back before the next tick.
    if (answers) frameHeard(P);
  }
  return now;
}

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  resetWatchdog();
});
afterEach(() => {
  mock.timers.reset();
  resetWatchdog();
});

test("a frame that answers its pings is left alone", async () => {
  frameStarting(P, 0);
  frameAttached(P);
  const pings = { n: 0 };
  for (let now = PING_MS; now <= PING_MS * 20; now += PING_MS) {
    watchdogTick(now, () => (pings.n++, true));
    frameHeard(P);
  }
  assert.equal(pings.n, 20);
  mock.timers.tick(60_000);
  assert.equal(generation(), 0);
  assert.equal(pluginsState().errors[P], undefined);
});

test("a hung frame is restarted after its pause, and the note goes once the new one loads", () => {
  frameStarting(P, 0);
  frameAttached(P);
  // Pinged, never answered.
  run(PING_MS, PING_MS + HUNG_MS + PING_MS, false);
  assert.equal(pluginsState().errors[P], l10n.plugins.installed.restarting(l10n.plugins.installed.notAnswering));
  assert.equal(generation(), 0, "not before its pause");
  mock.timers.tick(BACKOFF_MS[0]!);
  assert.equal(generation(), 1);
  remount(100_000);
  assert.equal(pluginsState().errors[P], undefined);
});

test("restarts back off, are capped, and then leave it stopped with Restart", () => {
  let now = 0;
  frameStarting(P, now);
  frameAttached(P);
  for (let n = 0; n < BACKOFF_MS.length; n++) {
    now = run(now + PING_MS, now + PING_MS + HUNG_MS + PING_MS, false);
    mock.timers.tick(BACKOFF_MS[n]! - 1);
    assert.equal(generation(), n, `restart ${n + 1} waits its pause`);
    mock.timers.tick(1);
    assert.equal(generation(), n + 1);
    remount(now);
  }
  // Out of restarts: stopped, and said so.
  run(now + PING_MS, now + PING_MS + HUNG_MS + PING_MS, false);
  mock.timers.tick(10 * 60_000);
  assert.equal(generation(), BACKOFF_MS.length);
  assert.equal(pluginsState().stalled[P], l10n.plugins.installed.notAnswering);
  assert.equal(pluginsState().errors[P], l10n.plugins.installed.stalled(l10n.plugins.installed.notAnswering, BACKOFF_MS.length));
  // The operator's Restart starts it over, with its restarts forgotten.
  restartPlugin(P);
  assert.equal(generation(), BACKOFF_MS.length + 1);
  assert.equal(pluginsState().stalled[P], undefined);
  assert.equal(pluginsState().errors[P], undefined);
  remount(now + 1);
  run(now + PING_MS, now + PING_MS + HUNG_MS + PING_MS, false);
  mock.timers.tick(BACKOFF_MS[0]!);
  assert.equal(generation(), BACKOFF_MS.length + 2, "restarted on its own again");
});

test("a frame that never loads, or can't be built, is restarted too", () => {
  frameStarting(P, 0);
  run(PING_MS, LOAD_MS + PING_MS, false);
  assert.equal(pluginsState().errors[P], l10n.plugins.installed.restarting(l10n.plugins.installed.notLoaded));
  mock.timers.tick(BACKOFF_MS[0]!);
  assert.equal(generation(), 1);
  remount(LOAD_MS * 2, false);
  frameFailed(P, "Its scripts are too large to run (16 MB at most).");
  mock.timers.tick(BACKOFF_MS[1]!);
  assert.equal(generation(), 2);
});

test("time asleep is not a hang", () => {
  frameStarting(P, 0);
  frameAttached(P);
  watchdogTick(PING_MS, () => true);
  // The computer slept with a ping out; the first tick after waking judges nothing.
  watchdogTick(PING_MS + 60 * 60_000, () => true);
  mock.timers.tick(60_000);
  assert.equal(generation(), 0);
  assert.equal(pluginsState().errors[P], undefined);
});

test("a frame up a while earns its restarts back", () => {
  let now = 0;
  frameStarting(P, now);
  frameAttached(P);
  for (let n = 0; n < BACKOFF_MS.length; n++) {
    now = run(now + PING_MS, now + PING_MS + HUNG_MS + PING_MS, false);
    mock.timers.tick(BACKOFF_MS[n]!);
    remount(now);
  }
  // Healthy for long enough: the next hang is restarted again rather than left stopped.
  now = run(now + PING_MS, now + HEALTHY_MS + PING_MS * 2, true);
  run(now + PING_MS, now + PING_MS + HUNG_MS + PING_MS, false);
  mock.timers.tick(BACKOFF_MS[0]!);
  assert.equal(pluginsState().stalled[P], undefined);
  assert.equal(generation(), BACKOFF_MS.length + 1);
});
