import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { coalesce } from "./coalesce.ts";

test("a burst runs once at once and once when the window ends, never more", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let runs = 0;
    const reload = coalesce(() => runs++, 500);
    reload();
    assert.equal(runs, 1, "the first event reloads at once");
    for (let i = 0; i < 20; i++) reload();
    mock.timers.tick(499);
    assert.equal(runs, 1, "nothing more inside the window");
    mock.timers.tick(1);
    assert.equal(runs, 2, "the burst's last change is read once the window ends");
    mock.timers.tick(500);
    assert.equal(runs, 2, "a quiet window runs nothing");
    reload();
    assert.equal(runs, 3, "after a quiet window the next event runs at once");
  } finally {
    mock.timers.reset();
  }
});

test("a steady stream reloads at most once per window", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let runs = 0;
    const reload = coalesce(() => runs++, 500);
    for (let t = 0; t < 2_000; t += 50) {
      reload();
      mock.timers.tick(50);
    }
    assert.ok(runs <= 5, `${runs} runs in two seconds`);
    assert.ok(runs >= 4, `${runs} runs: it keeps up`);
  } finally {
    mock.timers.reset();
  }
});
