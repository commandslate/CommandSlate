import assert from "node:assert/strict";
import { test } from "node:test";

import { chordKeys } from "./chordKeys.ts";

test("splits macOS glyph chords into modifiers and the key", () => {
  assert.deepEqual(chordKeys("⇧⌘E"), ["⇧", "⌘", "E"]);
  assert.deepEqual(chordKeys("⌃⇧␣"), ["⌃", "⇧", "␣"]);
  assert.deepEqual(chordKeys("⌘,"), ["⌘", ","]);
});

test("splits Windows and Linux chords on their pluses", () => {
  assert.deepEqual(chordKeys("Ctrl+Shift+E"), ["Ctrl", "Shift", "E"]);
});

test("keeps a lone key, even a plus or a modifier glyph", () => {
  assert.deepEqual(chordKeys("F5"), ["F5"]);
  assert.deepEqual(chordKeys("+"), ["+"]);
  assert.deepEqual(chordKeys("⌘"), ["⌘"]);
});
