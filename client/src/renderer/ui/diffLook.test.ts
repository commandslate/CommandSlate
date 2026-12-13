import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_DIFF_LOOK, DIFF_PRESETS, diffLookOf, diffPresetLook, diffPresetOf, storedDiffLook } from "./diffLook.ts";

test("nothing stored, or something that is not an object, reads as the default look", () => {
  for (const stored of [undefined, null, "rich", 3, []]) assert.equal(diffLookOf(stored), DEFAULT_DIFF_LOOK);
});

test("each stored part is read alone, and one this client does not know reads as the default's", () => {
  assert.deepEqual(diffLookOf({ numbers: true, marks: "bars", density: "roomy" }), { ...DEFAULT_DIFF_LOOK, numbers: true, marks: "bars", density: "roomy" });
  assert.deepEqual(diffLookOf({ numbers: "yes", marks: "dots", wrap: 1, height: "huge", extra: true }), DEFAULT_DIFF_LOOK);
});

test("the default look clears the setting, and any other is stored whole", () => {
  assert.equal(storedDiffLook({ ...DEFAULT_DIFF_LOOK }), null);
  const tall = { ...DEFAULT_DIFF_LOOK, height: "tall" as const };
  assert.equal(storedDiffLook(tall), tall);
});

test("a preset is told by what it sets, whatever the density and height", () => {
  assert.equal(diffPresetOf(DEFAULT_DIFF_LOOK), "plain");
  const rich = diffPresetLook("rich", { ...DEFAULT_DIFF_LOOK, density: "compact", height: "full" });
  assert.deepEqual(rich, { ...DIFF_PRESETS.rich, density: "compact", height: "full" });
  assert.equal(diffPresetOf(rich), "rich");
  assert.equal(diffPresetOf({ ...rich, wrap: false }), undefined);
});
