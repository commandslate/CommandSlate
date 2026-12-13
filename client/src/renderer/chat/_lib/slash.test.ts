// Run with `npm test` (node --test): a teammate's slash commands, and what a thread's catalog offers.
import assert from "node:assert/strict";
import { test } from "node:test";

import { RESERVED_SLASH_NAMES } from "../../../shared/plugins.ts";
import { asksToClear, builtInNames, catalog, draftCatalog, isBuiltIn, matches, slashQueryAt, slashToSkill, teammateCatalog } from "./slash.ts";

const skill = (name: string, origin = "user", description = "") => ({ name, description, origin });

test("a teammate lists its built-in ways of working first, then its skills", () => {
  const commands = teammateCatalog([skill("grilling", "user", "Grill a plan"), skill("release", "app")]);
  assert.deepEqual(commands.map((c) => c.name), ["deep-dive", "brainstorm", "grilling", "release"]);
  assert.deepEqual(commands.map((c) => c.kind), ["teammate", "teammate", "skill", "skill"]);
  assert.equal(commands[2]!.description, "Grill a plan");
  assert.equal(commands[3]!.source, "app");
  // None is carried out by the window: each goes to the engine as typed.
  assert.ok(commands.every((c) => c.action === undefined));
});

test("a skill named like a built-in is left to the built-in", () => {
  assert.deepEqual(teammateCatalog([skill("brainstorm")]).map((c) => c.name), ["deep-dive", "brainstorm"]);
});

test("a teammate's /clear is listed only where the engine can clear, and is the window's to carry out", () => {
  assert.ok(!teammateCatalog([]).some((c) => c.name === "clear"));
  const commands = teammateCatalog([skill("clear"), skill("release")], true);
  assert.deepEqual(commands.map((c) => c.name), ["deep-dive", "brainstorm", "clear", "release"]);
  assert.equal(commands[2]!.action, "clear");
  assert.ok(asksToClear("/clear"));
  assert.ok(asksToClear("  /Clear now "));
  assert.ok(!asksToClear("/clearing"));
  assert.ok(!asksToClear("please /clear"));
});

test("with no skills the built-ins still show, and the picker finds them", () => {
  const commands = teammateCatalog([]);
  assert.deepEqual(matches("brain", commands).map((c) => c.name), ["brainstorm"]);
  assert.deepEqual(matches("dive", commands).map((c) => c.name), ["deep-dive"]);
});

test("a plugin's slash command may take no built-in's name or alias", () => {
  const missing = builtInNames().filter((name) => !RESERVED_SLASH_NAMES.includes(name));
  assert.deepEqual(missing, [], "add these to shared/plugins.ts's RESERVED_SLASH_NAMES");
});

test("the new-thread box's / lists skills only, never a session or CLI built-in", () => {
  for (const name of ["clear", "usage", "compact", "model", "cost", "help", "status", "init", "review", "goal", "new", "approvals", "hooks", "context"]) {
    assert.ok(isBuiltIn(name), name);
  }
  assert.ok(isBuiltIn("Clear") && isBuiltIn("reset"), "case and aliases too");
  assert.ok(!isBuiltIn("release") && !isBuiltIn("security-review"));
  const commands = draftCatalog([skill("release", "web", "Cut a release"), skill("clear"), skill("usage"), skill("find-skills"), skill("compact", "app")]);
  assert.deepEqual(commands.map((c) => c.name), ["release", "find-skills"]);
  assert.ok(commands.every((c) => c.kind === "skill" && c.action === undefined));
  assert.equal(commands[0]!.source, "web");
  assert.deepEqual(matches("rel", commands).map((c) => c.name), ["release"]);
  assert.equal(slashQueryAt("/rel", 4), "rel");
});

test("a leading /skill starts the thread as $skill; anything else goes as typed", () => {
  const commands = draftCatalog([skill("release"), skill("web:deploy")]);
  assert.equal(slashToSkill("/release v2 today", commands), "$release v2 today");
  assert.equal(slashToSkill("  /web:deploy", commands), "$web:deploy");
  assert.equal(slashToSkill("/clear", commands), "/clear");
  assert.equal(slashToSkill("/releases", commands), "/releases");
  assert.equal(slashToSkill("use /release here", commands), "use /release here");
  assert.equal(slashToSkill("$release now", commands), "$release now");
});

test("/side is offered only on a Claude chat whose engine keeps side chats", () => {
  const names = (provider: string, capabilities: string[]) => catalog(provider, undefined, capabilities).map((c) => c.name);
  assert.ok(names("claude", ["btw1", "side1"]).includes("side"));
  // An engine before side chats still offers /btw, as its one card.
  const older = names("claude", ["btw1"]);
  assert.ok(older.includes("btw") && !older.includes("side"));
  assert.ok(!names("codex", ["btw1", "side1", "slash2"]).includes("side"));
  assert.ok(!names("gemini", ["btw1", "side1"]).includes("side"));
});
