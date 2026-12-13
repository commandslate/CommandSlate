import assert from "node:assert/strict";
import { test } from "node:test";

import { CHANNEL } from "../../shared/bridge.ts";
import { tabRule, tabsHear, WINDOW_ONLY_ASKS } from "./policy.ts";

test("every bridge channel has a decided rule for a tab", () => {
  // Refused outright: driving the Browser and popping a native menu over a window are an app window's alone.
  const refused = new Set<string>([CHANNEL.browserControl, CHANNEL.event, CHANNEL.showContextMenu, CHANNEL.forwardHostPort]);
  for (const channel of Object.values(CHANNEL)) {
    const rule = tabRule(channel, channel === CHANNEL.ask ? [{ type: "list" }] : []);
    if (refused.has(channel)) assert.equal(rule.kind, "refuse", channel);
    else assert.notEqual(rule.kind, "refuse", `${channel} needs a rule for tabs in policy.ts`);
  }
});

test("a tab never takes an app window's role on the shared engine connection", () => {
  for (const type of ["hostOutsideAgents", "browserControlResult", "answerOutsideApproval", "answerOperatorConfirm"]) {
    assert.ok(WINDOW_ONLY_ASKS.has(type));
    const rule = tabRule(CHANNEL.ask, [{ type }]);
    assert.equal(rule.kind, "answer", type);
    assert.equal((rule as { value: { ok: boolean } }).value.ok, false);
  }
  assert.equal(tabRule(CHANNEL.ask, [{ type: "spawn" }]).kind, "run");
  assert.equal(tabRule(CHANNEL.ask, [{}]).kind, "refuse");
  assert.equal(tabRule(CHANNEL.ask, ["list"]).kind, "refuse");
  // The rest of an app window's roles are quiet no's.
  for (const channel of [CHANNEL.popOut, CHANNEL.menu, CHANNEL.installUpdate, CHANNEL.micAccess, CHANNEL.answerPluginTool]) assert.equal(tabRule(channel, []).kind, "answer", channel);
  assert.equal(tabRule("cs:made-up", []).kind, "refuse");
});

test("tabs hear the engine's news but not a window's own events", () => {
  assert.equal(tabsHear({ type: "lines", sessionId: "s", count: 1 }), true);
  assert.equal(tabsHear({ type: "status", status: { state: "ready", dataDir: "/d" } }), true);
  assert.equal(tabsHear({ type: "browserActivity", activity: {} as never }), false);
  assert.equal(tabsHear({ type: "menu", command: { kind: "settings" } }), false);
});
