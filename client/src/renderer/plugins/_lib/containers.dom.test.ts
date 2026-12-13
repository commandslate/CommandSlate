import "../../test/dom.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { bindingsOf, defaultChord, KEY_ACTIONS } from "../../lib/keybindings.ts";
import {
  clampShare,
  clampStep,
  DEFAULT_SHARE,
  hotkeyRefusal,
  MAX_SHARE,
  MIN_PANE_PX,
  MIN_SHARE,
  parseHotkey,
  sameChord,
  serializeChord,
  shareAfterDrag,
  shareBounds,
  systemChords,
  type Chord,
} from "./containers.ts";

const chord = (key: string, more: Partial<Chord> = {}): Chord => ({ key, control: false, shift: false, alt: false, meta: false, ...more });

/** Every chord a plugin's Hotkey is refused on, on [mac], with the operator's [stored] key bindings. */
const taken = (mac: boolean, stored: Record<string, unknown> | null = null) => [
  ...Object.values(bindingsOf(stored, mac).chords),
  ...KEY_ACTIONS.map((a) => defaultChord(a, mac)),
  ...systemChords(mac),
];

test("mod is Cmd on a Mac and Ctrl elsewhere", () => {
  assert.deepEqual(parseHotkey("mod+shift+r", true), chord("r", { meta: true, shift: true }));
  assert.deepEqual(parseHotkey("mod+shift+r", false), chord("r", { control: true, shift: true }));
  assert.deepEqual(parseHotkey("ctrl+alt+arrowdown", true), chord("arrowdown", { control: true, alt: true }));
  assert.deepEqual(parseHotkey("f5", false), chord("f5"));
  assert.deepEqual(parseHotkey("mod+/", false), chord("/", { control: true }));
});

test("keys the catalog does not take are no chord", () => {
  for (const bad of ["", "mod", "mod+", "Mod+K", "mod+kk", "cmd+k", "mod+mod+k", "mod+ctrl+k", "hyper+k", "mod+f25", "mod+escape", "mod+tab", "k+mod", "mod++"]) {
    assert.equal(parseHotkey(bad, false), null, bad);
  }
  // On a Mac mod and meta are the one key.
  assert.equal(parseHotkey("mod+meta+k", true), null);
  assert.notEqual(parseHotkey("mod+meta+k", false), null);
});

test("a chord that would type or move in a control is refused", () => {
  for (const keys of ["k", "shift+k", "alt+e", "alt+shift+2", "space", "shift+space", "enter", "arrowup", "shift+arrowdown", "backspace"]) {
    assert.equal(hotkeyRefusal(parseHotkey(keys, true)!, []), "types", keys);
  }
  for (const keys of ["mod+k", "ctrl+alt+k", "alt+arrowup", "mod+enter", "f5", "shift+f5"]) {
    assert.equal(hotkeyRefusal(parseHotkey(keys, true)!, []), null, keys);
  }
});

test("every app shortcut is refused, on a Mac and elsewhere, rebound or not", () => {
  for (const mac of [true, false]) {
    const all = taken(mac);
    for (const action of KEY_ACTIONS) {
      const own = bindingsOf(null, mac).chords[action];
      assert.equal(hotkeyRefusal(own, all), "taken", `${action} on ${mac ? "mac" : "other"}`);
    }
    // The command palette, the composer's send-to-queue chord and Save by name.
    for (const keys of ["mod+k", "mod+shift+enter", "mod+s", "mod+shift+e", "mod+p", "mod+w"]) {
      assert.equal(hotkeyRefusal(parseHotkey(keys, mac)!, all), "taken", keys);
    }
  }
});

test("a chord the operator rebound an action to is refused, and its default stays refused", () => {
  const all = taken(false, { commandPalette: "ctrl+alt+p" });
  assert.equal(hotkeyRefusal(parseHotkey("ctrl+alt+p", false)!, all), "taken");
  assert.equal(hotkeyRefusal(parseHotkey("mod+k", false)!, all), "taken");
});

test("the window's and the system's own chords are refused", () => {
  for (const mac of [true, false]) {
    const all = taken(mac);
    for (const keys of ["mod+c", "mod+v", "mod+x", "mod+z", "mod+shift+z", "mod+a", "mod+q", "mod+,", "mod+f", "mod+=", "mod+-", "mod+0", "mod+alt+i", "f11", "f12"]) {
      assert.equal(hotkeyRefusal(parseHotkey(keys, mac)!, all), "taken", `${keys} on ${mac ? "mac" : "other"}`);
    }
    assert.equal(hotkeyRefusal(chord("f4", { alt: true }), all), "taken");
  }
});

test("a free chord is taken", () => {
  for (const mac of [true, false]) {
    for (const keys of ["mod+shift+u", "mod+alt+r", "ctrl+alt+n", "f6"]) {
      assert.equal(hotkeyRefusal(parseHotkey(keys, mac)!, taken(mac)), null, keys);
    }
  }
});

test("sameChord compares every modifier", () => {
  assert.ok(sameChord(chord("k", { meta: true }), chord("k", { meta: true })));
  assert.ok(!sameChord(chord("k", { meta: true }), chord("k", { control: true })));
  assert.ok(!sameChord(chord("k", { meta: true }), chord("k", { meta: true, shift: true })));
});

test("a Splitter's share stays between its limits, and nonsense is the default", () => {
  assert.equal(clampShare(0.3), 0.3);
  assert.equal(clampShare("0.25"), 0.25);
  assert.equal(clampShare(0), MIN_SHARE);
  assert.equal(clampShare(5), MAX_SHARE);
  for (const bad of [undefined, null, "", "half", NaN, Infinity, {}, [0.2]]) assert.equal(clampShare(bad), DEFAULT_SHARE, String(bad));
  assert.equal(clampShare(1 / 3), 0.333);
});

test("a drag moves the share by its part of the split, within the limits", () => {
  assert.equal(shareAfterDrag(0.5, 100, 1000), 0.6);
  assert.equal(shareAfterDrag(0.5, -100, 1000), 0.4);
  assert.equal(shareAfterDrag(0.4, 50, 0), 0.4);
});

test("a drag or key never leaves a pane under MIN_PANE_PX, or under half when the split is smaller than two", () => {
  // 400px: each pane keeps 120px, so the first holds 120 to 280.
  assert.equal(shareAfterDrag(0.5, -1000, 400), MIN_PANE_PX / 400);
  assert.equal(shareAfterDrag(0.5, 1000, 400), 1 - MIN_PANE_PX / 400);
  // Held to three places for the data model.
  assert.equal(shareAfterDrag(0.5, -1000, 452), 0.265);
  // 1000px: 12% to 88%, wider than the value's own 10% to 90%.
  assert.deepEqual(shareBounds(1000), { min: 0.12, max: 0.88 });
  // 200px: two panes of 120 cannot both fit, so the seam stays in the middle.
  assert.deepEqual(shareBounds(200), { min: 0.5, max: 0.5 });
  assert.equal(shareAfterDrag(0.5, -16, 200), 0.5);
  // A value of 0.1 in a 400px split opens at 120px, not 40.
  assert.equal(clampShare(0.1, shareBounds(400)), 0.3);
  // Unmeasured, the value's own limits.
  assert.deepEqual(shareBounds(0), { min: MIN_SHARE, max: MAX_SHARE });
});

test("the guard's list of the app's own shortcuts is every default and system chord, on a Mac and elsewhere", () => {
  const file = new URL("../../../../../rust/engine/src/mcp_server/plugin_catalog_containers.json", import.meta.url);
  const listed = (JSON.parse(readFileSync(file, "utf8")) as { appShortcuts: Record<"mac" | "other", string[]> }).appShortcuts;
  for (const mac of [true, false]) {
    const own = [...new Set([...KEY_ACTIONS.map((a) => defaultChord(a, mac)), ...systemChords(mac)].map(serializeChord))].sort();
    assert.deepEqual([...listed[mac ? "mac" : "other"]].sort(), own, mac ? "mac" : "other");
  }
});

test("a Stepper's step is a whole step it has", () => {
  assert.equal(clampStep(2, 4), 2);
  assert.equal(clampStep("1", 4), 1);
  assert.equal(clampStep(9, 4), 3);
  assert.equal(clampStep(-1, 4), 0);
  assert.equal(clampStep(1.7, 4), 1);
  for (const bad of [undefined, null, "", "two", NaN, {}]) assert.equal(clampStep(bad, 4), 0, String(bad));
  assert.equal(clampStep(2, 0), 0);
});
