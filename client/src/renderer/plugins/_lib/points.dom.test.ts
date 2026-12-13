import "../../test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import type { InstalledPlugin, PluginContributions, PluginManifest } from "../../../shared/plugins.ts";
import { composerCall, dropGrants, grantComposer, GRANT_MS, mountComposer, type ComposerHandle } from "./composers.ts";
import { slashAnswerOf } from "./composerPoints.ts";
import { composerButtons, menuGroups, MENU_ITEMS_PER_PLUGIN, MESSAGE_TEXT_CAP, slashCommands, visibleTarget, whenMatches, type MenuTarget } from "./points.ts";

const manifest = (id: string, contributes: PluginContributions, permissions?: PluginManifest["permissions"]): PluginManifest => ({ format: "commandslate.plugin/1", id, name: id.toUpperCase(), version: "1.0.0", contributes, permissions });
const installed = (m: PluginManifest, over: Partial<InstalledPlugin> = {}): InstalledPlugin => ({ manifest: m, dir: `/p/${m.id}`, enabled: true, runs: true, installedAt: "", ...over });
const state = (...plugins: InstalledPlugin[]) => ({ installed: plugins, stalled: {} as Record<string, string> });

const thread: MenuTarget = { kind: "thread", id: "t1", title: "Fix login", branch: "fix/login", repos: ["app"] };
const message: MenuTarget = { kind: "message", threadId: "t1", messageId: "m1", role: "assistant", text: "x".repeat(MESSAGE_TEXT_CAP + 5) };
const repo: MenuTarget = { kind: "repo", name: "app", path: "/src/app", remote: null };

test("a plugin sees ids always, and titles, text, branches and paths only with threads", () => {
  const blind = manifest("blind", {});
  const reader = manifest("reader", {}, { threads: "read" });
  assert.deepEqual(visibleTarget(blind, thread), { kind: "thread", id: "t1" });
  assert.deepEqual(visibleTarget(reader, thread), { kind: "thread", id: "t1", title: "Fix login", branch: "fix/login", repos: ["app"] });
  assert.deepEqual(visibleTarget(blind, message), { kind: "message", threadId: "t1", messageId: "m1", role: "assistant" });
  const read = visibleTarget(reader, message);
  assert.equal((read.text as string).length, MESSAGE_TEXT_CAP);
  assert.equal(read.capped, true);
  assert.deepEqual(visibleTarget(blind, repo), { kind: "repo", name: "app" });
  assert.deepEqual(visibleTarget(reader, repo), { kind: "repo", name: "app", path: "/src/app", remote: null });
  assert.deepEqual(visibleTarget(blind, { kind: "file", path: "app/src/a.ts", repo: "app" }), { kind: "file", path: "app/src/a.ts", repo: "app" });
  assert.deepEqual(visibleTarget(blind, { kind: "teammate", id: "b1", name: "Ada" }), { kind: "teammate", id: "b1", name: "Ada" });
});

test("a when matches the fields it names, lists by any, and never a field the plugin cannot see", () => {
  assert.ok(whenMatches(undefined, {}));
  assert.ok(whenMatches({ role: "assistant" }, { role: "assistant" }));
  assert.ok(!whenMatches({ role: "user" }, { role: "assistant" }));
  assert.ok(whenMatches({ repos: ["web", "app"] }, { repos: ["app"] }));
  assert.ok(whenMatches({ repos: "app" }, { repos: ["app"] }));
  assert.ok(!whenMatches({ title: "Fix login" }, { id: "t1" }));
});

test("menu items come grouped per plugin by name, only where they go, from live plugins, capped", () => {
  const many = Array.from({ length: MENU_ITEMS_PER_PLUGIN + 2 }, (_, i) => ({ id: `m${i}`, title: `M${i}`, where: ["thread" as const] }));
  const s = state(
    installed(manifest("zed", { menus: many })),
    installed(manifest("alpha", { menus: [{ id: "a", title: "A", where: ["message"] }, { id: "b", title: "B", where: ["thread"], when: { role: "user" } }] })),
    installed(manifest("off", { menus: [{ id: "o", title: "O", where: ["thread"] }] }), { enabled: false }),
    installed(manifest("stuck", { menus: [{ id: "s", title: "S", where: ["thread"] }] })),
  );
  s.stalled = { stuck: "it stopped answering" };
  const groups = menuGroups(s, "thread", thread);
  assert.deepEqual(groups.map((g) => g.plugin), ["zed"]);
  assert.equal(groups[0]!.items.length, MENU_ITEMS_PER_PLUGIN);
  assert.deepEqual(menuGroups(s, "message", message).map((g) => [g.plugin, g.items.map((i) => i.id)]), [["alpha", ["a"]]]);
});

test("a plugin's slash command gives way to the chat's own and to an earlier plugin's", () => {
  const s = state(
    installed(manifest("b-plugin", { slashCommands: [{ name: "standup", description: "B" }, { name: "deploy", description: "B" }] })),
    installed(manifest("a-plugin", { slashCommands: [{ name: "standup", description: "A" }, { name: "only-teams", description: "A", where: ["teammate"] }] })),
  );
  const listed = slashCommands(s, "thread", (name) => name === "deploy");
  assert.deepEqual(listed.map((c) => [c.plugin, c.command.name]), [["a-plugin", "standup"]]);
  assert.deepEqual(slashCommands(s, "teammate", () => false).map((c) => c.command.name), ["standup", "only-teams", "deploy"]);
});

test("composer buttons go where they say", () => {
  const s = state(installed(manifest("p", { composer: [{ id: "any", title: "Any", icon: "star" }, { id: "mates", title: "Mates", icon: "star", where: ["teammate"] }] })));
  assert.deepEqual(composerButtons(s, "thread").map((b) => b.button.id), ["any"]);
  assert.deepEqual(composerButtons(s, "teammate").map((b) => b.button.id), ["any", "mates"]);
});

test("a slash answer is one thing to do, and anything else is nothing", () => {
  assert.deepEqual(slashAnswerOf({ replace: "a", insert: "b" }), { op: "replace", text: "a" });
  assert.deepEqual(slashAnswerOf({ insert: "b" }), { op: "insert", text: "b" });
  assert.deepEqual(slashAnswerOf({ send: "hi" }), { op: "send", text: "hi" });
  assert.deepEqual(slashAnswerOf({ send: "  " }), { op: "none" });
  for (const raw of [null, undefined, "text", 3, [], { other: 1 }, { replace: 4 }]) assert.deepEqual(slashAnswerOf(raw), { op: "none" });
});

/** A composer that records what a plugin did with it. */
function box(chatKey = "t1") {
  const done: string[] = [];
  let key = chatKey;
  const handle: ComposerHandle = {
    chatKey: () => key,
    target: () => `thread:${chatKey}`,
    insert: (t) => void done.push(`insert ${t}`),
    replace: (t) => void done.push(`replace ${t}`),
    send: async (t) => (done.push(`send ${t ?? "(box)"}`), true),
  };
  const mounted = mountComposer(handle);
  return { done, mounted, move: (to: string) => void (key = to) };
}

test("a plugin writes only in the composer that invoked it, while it stays on that chat", async () => {
  const a = box();
  const token = grantComposer("p", a.mounted.id, 1000);
  await composerCall("p", "insert", "hello", token, 1000);
  await composerCall("p", "replace", "all", undefined, 1000);
  assert.equal(await composerCall("p", "send", null, token, 1000), true);
  assert.deepEqual(a.done, ["insert hello", "replace all", "send (box)"]);
  await assert.rejects(composerCall("other", "insert", "x", token, 1000), /no composer invoked/);
  await assert.rejects(composerCall("p", "insert", "x", token, 1000 + GRANT_MS + 1), /gone/);
  await assert.rejects(composerCall("p", "insert", undefined, token, 1000), /takes the text/);
  await assert.rejects(composerCall("p", "insert", 5, token, 1000), /string/);
  await assert.rejects(composerCall("p", "delete", "x", token, 1000), /no composer.delete/);
  a.move("t2");
  await assert.rejects(composerCall("p", "insert", "x", token, 1000), /gone/);
  const b = box();
  const second = grantComposer("p", b.mounted.id, 1000);
  b.mounted.unmount();
  await assert.rejects(composerCall("p", "insert", "x", second, 1000), /gone/);
  const c = box();
  const third = grantComposer("p", c.mounted.id, 1000);
  dropGrants("p");
  await assert.rejects(composerCall("p", "insert", "x", third, 1000), /no composer invoked/);
});
