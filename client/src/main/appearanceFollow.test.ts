import assert from "node:assert/strict";
import { test } from "node:test";

import { appearanceFollow, type ThemeSource } from "./appearanceFollow.ts";

const tracked = () => {
  const applied: ThemeSource[] = [];
  return { applied, follow: appearanceFollow((source) => applied.push(source)) };
};

test("the window in front sets the appearance from its deck", () => {
  const { applied, follow } = tracked();
  follow.report(1, true, true);
  follow.report(1, false, true);
  assert.deepEqual(applied, ["dark", "light"]);
});

test("the same appearance again is not reapplied", () => {
  const { applied, follow } = tracked();
  follow.report(1, true, true);
  follow.report(1, true, true);
  follow.report(2, true, true);
  assert.deepEqual(applied, ["dark"]);
});

test("a window behind is remembered and applied when it comes to the front", () => {
  const { applied, follow } = tracked();
  follow.report(1, true, true);
  follow.report(2, false, false);
  assert.deepEqual(applied, ["dark"]);
  follow.focus(2);
  follow.focus(1);
  assert.deepEqual(applied, ["dark", "light", "dark"]);
});

test("a window that has not said its deck, or has closed, changes nothing on focus", () => {
  const { applied, follow } = tracked();
  follow.report(1, true, true);
  follow.report(2, false, false);
  follow.closed(2);
  follow.focus(2);
  follow.focus(3);
  assert.deepEqual(applied, ["dark"]);
});

test("anything but a boolean from a page is ignored", () => {
  const { applied, follow } = tracked();
  for (const bad of ["dark", 1, null, undefined, {}]) follow.report(1, bad, true);
  follow.focus(1);
  assert.deepEqual(applied, []);
});
