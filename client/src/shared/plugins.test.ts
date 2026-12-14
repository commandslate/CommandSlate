import assert from "node:assert/strict";
import { test } from "node:test";

import { agentContextProblem, threadOwnerProblem, hostAllowed, insidePath, isGitRef, isGitUrl, manifestProblem, type PluginManifest } from "./plugins.ts";

const base = { format: "commandslate.plugin/1", id: "issues", name: "Issues", version: "1.0.0" };

test("a minimal manifest is one, and the id, format and name are required", () => {
  assert.equal(manifestProblem(base), null);
  assert.match(manifestProblem({ ...base, format: "x" })!, /format/);
  assert.equal(manifestProblem({ ...base, enabledByDefault: false }), null);
  assert.match(manifestProblem({ ...base, enabledByDefault: "no" })!, /enabledByDefault/);
  assert.match(manifestProblem({ ...base, id: "Has Space" })!, /id/);
  assert.match(manifestProblem({ ...base, id: "a--b" })!, /id/);
  assert.match(manifestProblem({ ...base, name: "" })!, /name/);
  assert.match(manifestProblem([])!, /object/);
});

test("permissions take only the values the runtime knows", () => {
  assert.equal(manifestProblem({ ...base, permissions: { hosts: ["api.linear.app", "*.atlassian.net"], threads: "write", data: "read", git: true } }), null);
  assert.match(manifestProblem({ ...base, permissions: { data: "write" } })!, /data/);
  assert.match(manifestProblem({ ...base, permissions: { threads: "all" } })!, /threads/);
  assert.match(manifestProblem({ ...base, permissions: { hosts: ["https://api.linear.app"] } })!, /hosts/);
  assert.match(manifestProblem({ ...base, permissions: { hosts: ["*"] } })!, /hosts/);
  assert.match(manifestProblem({ ...base, permissions: { secrets: "yes" } })!, /secrets/);
});

test("scripts stay inside the plugin's folder", () => {
  assert.equal(manifestProblem({ ...base, main: ["lib/a.js", "main.js"] }), null);
  for (const main of ["../x.js", "/etc/x.js", "a/../../x.js", "a\\x.js", "./x.js", []]) assert.match(manifestProblem({ ...base, main })!, /main/);
});

test("contributions need ids and titles, unique, and agent tools may not take CommandSlate's own names", () => {
  const tool = { name: "get_ticket", description: "Read a ticket.", inputSchema: { type: "object" } };
  assert.equal(manifestProblem({ ...base, contributes: { pages: [{ id: "issues", title: "Issues" }], agentTools: [tool] } }), null);
  assert.match(manifestProblem({ ...base, contributes: { pages: [{ id: "a", title: "A" }, { id: "a", title: "B" }] } })!, /share/);
  assert.match(manifestProblem({ ...base, contributes: { agentTools: [tool] } }, ["get_ticket"])!, /CommandSlate's own/);
  assert.match(manifestProblem({ ...base, contributes: { agentTools: [{ ...tool, name: "Bad-Name" }] } })!, /snake_case/);
  assert.match(manifestProblem({ ...base, contributes: { agentTools: [{ ...tool, inputSchema: { type: "string" } }] } })!, /inputSchema/);
});

test("an agent tool may name what it proposes, and the bot hooks are known", () => {
  const tool = { name: "file_issue", description: "File an issue.", inputSchema: { type: "object" } };
  const hooks = ["bot.trigger", "thread.finished", "check.failed", "pr.opened"];
  assert.equal(manifestProblem({ ...base, contributes: { agentTools: [{ ...tool, proposes: "ticket" }], hooks } }), null);
  assert.match(manifestProblem({ ...base, contributes: { agentTools: [{ ...tool, proposes: "Not A Word" }] } })!, /proposes/);
  assert.match(manifestProblem({ ...base, contributes: { hooks: ["bot.whatever"] } })!, /hook/);
});

test("themes and backdrops a plugin brings are plain look ids, never paths", () => {
  assert.equal(manifestProblem({ ...base, contributes: { themes: ["deep-sea"], backdrops: ["night-rain"] } }), null);
  for (const id of ["../x", "a/b", "Deep", "off", ""]) assert.match(manifestProblem({ ...base, contributes: { backdrops: [id] } })!, /backdrops/);
  assert.match(manifestProblem({ ...base, contributes: { themes: ["a", "a"] } })!, /share/);
});

test("a page glyph is path data and circles only", () => {
  const page = (glyph: unknown) => ({ ...base, contributes: { pages: [{ id: "issues", title: "Issues", glyph }] } });
  assert.equal(manifestProblem(page({ rotate: -13, paths: [{ d: "M4.7 6.5H19.3Z" }], circles: [{ cx: 9.2, cy: 12, r: 2, accent: true }] })), null);
  assert.match(manifestProblem(page({ paths: [{ d: "M0 0\"/><script>" }] }))!, /glyph/);
  assert.match(manifestProblem(page({ paths: [] }))!, /glyph/);
  assert.match(manifestProblem(page({ circles: [{ cx: "1", cy: 1, r: 1 }] }))!, /glyph/);
});

test("a host rule matches the host or, with *., only its subdomains", () => {
  const m = { ...base, permissions: { hosts: ["api.linear.app", "*.atlassian.net"] } } as PluginManifest;
  assert.ok(hostAllowed(m, "api.linear.app"));
  assert.ok(hostAllowed(m, "API.Linear.app"));
  assert.ok(hostAllowed(m, "acme.atlassian.net"));
  assert.ok(!hostAllowed(m, "atlassian.net"));
  assert.ok(!hostAllowed(m, "evilatlassian.net"));
  assert.ok(!hostAllowed(m, "api.linear.app.evil.com"));
  assert.ok(!hostAllowed(m, "linear.app"));
  assert.ok(!hostAllowed({ ...base } as PluginManifest, "api.linear.app"));
});

test("a plugin's git URL is a remote one git cannot read as an option or a local path", () => {
  for (const url of ["https://gitlab.com/commandslate/issues-plugin.git", "ssh://git@github.com/a/b.git", "git@gitlab.com:commandslate/issues-plugin.git"]) assert.ok(isGitUrl(url), url);
  for (const url of ["", "file:///etc", "/Users/me/plugin", "../plugin", "-uhttps://x", "--upload-pack=touch /tmp/x", "ext::sh -c touch", "http://plain.example/a.git", "https://a.b/c d", "https://a.b/$(x)", "https://a.b/c;rm"])
    assert.ok(!isGitUrl(url), url);
});

test("a plugin's branch or tag is a plain name", () => {
  for (const ref of ["main", "v1.2.0", "release/1.x"]) assert.ok(isGitRef(ref), ref);
  for (const ref of ["", "-b", "--upload-pack=x", "a..b", "main.lock", "main/", "a b", "../x"]) assert.ok(!isGitRef(ref), ref);
});

test("a hand-off opts teammates in by how their threads start, and only a hand-off does", () => {
  const handOff = { for: ["teammate"], slot: "handOff", text: "Hand work on as a ticket." };
  assert.equal(agentContextProblem([handOff, { for: ["thread"], text: "Notes." }]), null);
  assert.equal(agentContextProblem([{ ...handOff, threadStart: ["auto"] }, { ...handOff, threadStart: ["auto", "propose", "never"] }]), null);
  assert.match(agentContextProblem([{ ...handOff, threadStart: [] }])!, /threadStart/);
  assert.match(agentContextProblem([{ ...handOff, threadStart: ["builder"] }])!, /threadStart/);
  assert.match(agentContextProblem([{ ...handOff, threadStart: "auto" }])!, /threadStart/);
  assert.match(agentContextProblem([{ for: ["teammate"], text: "x", threadStart: ["auto"] }])!, /handOff/);
  assert.match(agentContextProblem({ for: ["teammate"] })!, /list/);
  assert.match(agentContextProblem(["text"])!, /object/);
});

test("a plugin starts a teammate's own thread only for a teammate of the open workspace", () => {
  const team = [{ id: "mate-b" }, { id: "mate-s" }];
  assert.equal(threadOwnerProblem("mate-b", team), null);
  assert.match(threadOwnerProblem("mate-x", team)!, /no teammate mate-x/);
  assert.match(threadOwnerProblem("", team)!, /teammateId/);
  assert.match(threadOwnerProblem(7, team)!, /teammateId/);
});

test("menus need an id, a title and places from the list, and a when the runtime can match", () => {
  const menu = { id: "copy-link", title: "Copy link", where: ["thread", "message"] };
  assert.equal(manifestProblem({ ...base, contributes: { menus: [menu, { ...menu, id: "two", icon: "link", when: { role: "assistant", repos: ["app"], capped: false } }] } }), null);
  assert.match(manifestProblem({ ...base, contributes: { menus: [{ ...menu, where: ["sidebar"] }] } })!, /where must list places/);
  assert.match(manifestProblem({ ...base, contributes: { menus: [{ ...menu, where: [] }] } })!, /where/);
  assert.match(manifestProblem({ ...base, contributes: { menus: [{ id: "x", where: ["thread"] }] } })!, /id and a title/);
  assert.match(manifestProblem({ ...base, contributes: { menus: [{ ...menu, id: "Bad Id" }] } })!, /id and a title/);
  assert.match(manifestProblem({ ...base, contributes: { menus: [{ ...menu, when: {} }] } })!, /when/);
  assert.match(manifestProblem({ ...base, contributes: { menus: [{ ...menu, when: { role: { not: "user" } } }] } })!, /when/);
  assert.match(manifestProblem({ ...base, contributes: { menus: [menu, menu] } })!, /share an id/);
  assert.match(manifestProblem({ ...base, contributes: { menus: Array.from({ length: 21 }, (_, i) => ({ ...menu, id: `m${i}` })) } })!, /at most 20/);
});

test("row actions and composer buttons are icons, capped", () => {
  const action = { id: "pin", title: "Pin", icon: "pin" };
  assert.equal(manifestProblem({ ...base, contributes: { rowActions: [action], composer: [{ ...action, where: ["teammate"] }] } }), null);
  assert.match(manifestProblem({ ...base, contributes: { rowActions: [{ id: "pin", title: "Pin" }] } })!, /needs an icon/);
  assert.match(manifestProblem({ ...base, contributes: { composer: [{ id: "pin", title: "Pin" }] } })!, /needs an icon/);
  assert.match(manifestProblem({ ...base, contributes: { rowActions: [action, { ...action, id: "b" }, { ...action, id: "c" }, { ...action, id: "d" }] } })!, /at most 3/);
  assert.match(manifestProblem({ ...base, contributes: { composer: [{ ...action, where: ["terminal"] }] } })!, /thread or teammate/);
  assert.match(manifestProblem({ ...base, contributes: { composer: [action, action] } })!, /share an id/);
});

test("slash commands are named as the composer types them and never take a built-in's or a CLI's name", () => {
  const cmd = { name: "standup", description: "Writes today's standup", args: "<team>" };
  assert.equal(manifestProblem({ ...base, contributes: { slashCommands: [cmd, { name: "ticket-link", description: "Links a ticket", where: ["thread"] }] } }), null);
  for (const name of ["Standup", "two words", "-x", "a".repeat(33), ""]) assert.match(manifestProblem({ ...base, contributes: { slashCommands: [{ ...cmd, name }] } })!, /needs a name/, name);
  for (const name of ["clear", "compact", "model", "goal", "review"]) assert.match(manifestProblem({ ...base, contributes: { slashCommands: [{ ...cmd, name }] } })!, /CommandSlate's or a CLI's own/, name);
  assert.match(manifestProblem({ ...base, contributes: { slashCommands: [{ name: "x" }] } })!, /description/);
  assert.match(manifestProblem({ ...base, contributes: { slashCommands: [{ ...cmd, args: "a".repeat(61) }] } })!, /args/);
  assert.match(manifestProblem({ ...base, contributes: { slashCommands: [cmd, cmd] } })!, /share a name/);
  assert.match(manifestProblem({ ...base, contributes: { slashCommands: Array.from({ length: 11 }, (_, i) => ({ ...cmd, name: `c${i}` })) } })!, /at most 10/);
});

test("insidePath refuses anything that climbs, roots or hides", () => {
  assert.ok(insidePath("assets/linear.svg"));
  for (const p of ["", "/a", "../a", "a/../b", "a//b", "a\\b", "./a", "a/."]) assert.ok(!insidePath(p), p);
});
