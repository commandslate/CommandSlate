// What Settings works out about its settings: which differ from their
// default (the dot and Reset), what a reset writes, and which rows a search
// finds.
import assert from "node:assert/strict";
import { test } from "node:test";

import { changedFromDefault } from "../../lib/settingValues.ts";
import { changedAppKeys, matchesSearch, NO_SPACE_DEFAULTS, resetValues, searchWords, spaceAgent, spaceDefaultsOf, spaceTuning, workspaceChanged } from "./model.ts";

test("an app setting is changed only when what it reads as differs from its default", () => {
  assert.equal(changedFromDefault({}, "terminalFontSize"), false, "nothing stored");
  assert.equal(changedFromDefault({ terminalFontSize: null }, "terminalFontSize"), false, "cleared");
  assert.equal(changedFromDefault({ terminalLigatures: false }, "terminalLigatures"), false, "the default, stored");
  assert.equal(changedFromDefault({ terminalLigatures: true }, "terminalLigatures"), true);
  // A value of the wrong kind reads as the default, so nothing shows as changed.
  assert.equal(changedFromDefault({ terminalLigatures: "yes" }, "terminalLigatures"), false);
});

test("a key with no default (a list or an object the app keeps) is changed once something is in it", () => {
  assert.equal(changedFromDefault({}, "keyBindings"), false);
  assert.equal(changedFromDefault({ keyBindings: {} }, "keyBindings"), false);
  assert.equal(changedFromDefault({ keyBindings: { newThread: "Mod+Shift+N" } }, "keyBindings"), true);
});

test("the sidebar rows are changed only once a row is turned off", () => {
  assert.equal(changedFromDefault({}, "sidebarRows"), false);
  assert.equal(changedFromDefault({ sidebarRows: ["team"] }, "sidebarRows"), false);
  assert.equal(changedFromDefault({ sidebarRows: [] }, "sidebarRows"), true);
});

test("a space setting is changed only when stored and not its default; blank text is no value", () => {
  assert.equal(workspaceChanged({}, "diff_base"), false);
  assert.equal(workspaceChanged({ diff_base: "remote" }, "diff_base"), false);
  assert.equal(workspaceChanged({ diff_base: "local" }, "diff_base"), true);
  assert.equal(workspaceChanged({ custom_system_prompt: "   " }, "custom_system_prompt"), false);
  assert.equal(workspaceChanged({ custom_system_prompt: "Be brief." }, "custom_system_prompt"), true);
});

test("a space's default agent applies only while the engine lists it installed", () => {
  const harness = (id: string, installed: boolean) => ({ id, installed, models: [{ id: `${id}-1` }], efforts: ["low", "high"], defaultModel: `${id}-1`, defaultEffort: "low" });
  const providers = [harness("claude", true), harness("codex", true), harness("grok", false)];
  // Unset: nothing, so each start keeps its own rule.
  assert.deepEqual(spaceDefaultsOf({}), NO_SPACE_DEFAULTS);
  assert.equal(spaceTuning(NO_SPACE_DEFAULTS, providers), null);
  assert.equal(workspaceChanged({}, "default_agent"), false);
  // Set: that agent, with the space's model and level.
  const set = spaceDefaultsOf({ default_agent: "codex", default_model: "gpt-5", default_effort: "high" });
  assert.deepEqual(spaceTuning(set, providers), { provider: "codex", model: "gpt-5", effort: "high" });
  assert.equal(workspaceChanged({ default_agent: "codex" }, "default_agent"), true);
  // A level the agent does not offer, or none: the agent's own.
  assert.deepEqual(spaceTuning({ agent: "codex", model: null, effort: "max" }, providers), { provider: "codex", model: "codex-1", effort: "low" });
  // Set to an agent that is not installed, or not listed: as if unset.
  assert.equal(spaceAgent({ ...set, agent: "grok" }, providers), null);
  assert.equal(spaceTuning({ ...set, agent: "gone" }, providers), null);
});

test("a reset clears each key, so its default applies and it reads as unchanged", () => {
  assert.deepEqual(resetValues(["terminalFontSize", "iconPack"]), { terminalFontSize: null, iconPack: null });
  const before: Record<string, unknown> = { terminalFontSize: 16, iconPack: "phosphor" };
  const after = { ...before, ...resetValues(["terminalFontSize", "iconPack"]) };
  assert.deepEqual(changedAppKeys(after, ["terminalFontSize", "iconPack"]), []);
});

test("a search matches when every word is somewhere in the texts, ignoring case", () => {
  assert.deepEqual(searchWords("  Cursor   BLINK "), ["cursor", "blink"]);
  assert.equal(matchesSearch(["cursor", "blink"], ["Terminal", "Cursor blinks", undefined]), true);
  assert.equal(matchesSearch(["cursor", "font"], ["Terminal", "Cursor blinks"]), false);
  // Words may come from different texts: the category's name and the row's own.
  assert.equal(matchesSearch(["git", "sync"], ["Git", null, "Keep repos up to date", "sync remotes"]), true);
});
