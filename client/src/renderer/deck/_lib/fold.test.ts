import assert from "node:assert/strict";
import { test } from "node:test";

import { adapting } from "./fold.ts";

const TABS = ["files", "terminal", "git", "browser", "checks"];
const FULL = 100;
const ICON = 30;
const full = () => FULL;
const icon = () => ICON;

test("every tab keeps its name when all of them fit", () => {
  const { shown, icons } = adapting(TABS, "files", full, icon, 500, 28);
  assert.deepEqual(shown, TABS);
  assert.equal(icons.size, 0);
});

test("short of room, the front tab keeps its name and the rest show as icons, none folded", () => {
  const { shown, icons } = adapting(TABS, "git", full, icon, FULL + 4 * ICON, 28);
  assert.deepEqual(shown, TABS);
  assert.deepEqual([...icons].sort(), ["browser", "checks", "files", "terminal"]);
});

test("only when even the icons do not fit do some fold behind the more button", () => {
  const { shown, icons } = adapting(TABS, "checks", full, icon, FULL + 28 + 2 * ICON, 28);
  assert.deepEqual(shown, ["files", "terminal", "checks"]);
  assert.deepEqual([...icons], ["files", "terminal"]);
});
