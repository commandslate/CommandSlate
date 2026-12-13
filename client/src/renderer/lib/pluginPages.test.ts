import assert from "node:assert/strict";
import { test } from "node:test";

import { pluginPageKey, pluginPageShownIn, withPluginShown } from "./pluginPages.ts";

test("a plugin turned on shows all its pages and leaves others' hidden", () => {
  assert.deepEqual(withPluginShown(["issues/issues", "issues/board", "notes/today", "issues-plus/x"], "issues"), ["notes/today", "issues-plus/x"]);
  assert.deepEqual(withPluginShown([], "issues"), []);
  assert.equal(pluginPageKey("issues", "issues"), "issues/issues");
});

test("a page hidden in one space still shows in the others; hidden everywhere, it shows in none", () => {
  const hidden = [pluginPageKey("issues", "issues", "acme"), pluginPageKey("pipelines", "pipelines")];
  assert.equal(pluginPageKey("issues", "issues", "acme"), "issues/issues@acme");
  assert.equal(pluginPageShownIn(hidden, "issues", "issues", "acme"), false);
  assert.equal(pluginPageShownIn(hidden, "issues", "issues", "portal"), true);
  assert.equal(pluginPageShownIn(hidden, "pipelines", "pipelines", "portal"), false);
  assert.deepEqual(withPluginShown(hidden, "issues"), [pluginPageKey("pipelines", "pipelines")], "turned on, it shows in every space again");
});
