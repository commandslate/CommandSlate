import assert from "node:assert/strict";
import { test } from "node:test";

import { l10n } from "../../l10n.ts";
import { DEFAULT_BAR, normalize, OVERFLOW_ORDER } from "./bottomBar.ts";

test("a layout saved before the worktrees segment gets it beside sessions, on the side it was", () => {
  const saved = { order: ["engine", "terminal", "runs", "launch", "gap", "whisper", "resources", "accounts", "usage", "sessions"], hidden: ["usage"] };
  const { order, hidden } = normalize(saved);
  assert.equal(order[order.indexOf("sessions") + 1], "worktrees");
  assert.ok(order.indexOf("worktrees") > order.indexOf("gap"));
  assert.deepEqual(hidden, ["usage"]);
});

test("the worktrees segment is shown by default, named, and can move into the overflow menu", () => {
  assert.ok(DEFAULT_BAR.order.includes("worktrees"));
  assert.ok(!DEFAULT_BAR.hidden.includes("worktrees"));
  assert.ok(OVERFLOW_ORDER.includes("worktrees"));
  assert.equal(l10n.bottomBar.items.worktrees, "Worktrees");
});

test("the worktrees words count and size", () => {
  assert.equal(l10n.worktreesUsageLabel(1, "120 MB"), "1 worktree · 120 MB");
  assert.equal(l10n.worktreesUsageLabel(4, "3.1 GB"), "4 worktrees · 3.1 GB");
  assert.equal(l10n.worktreesUsageTip(2, "1.0 GB"), "2 worktrees, 1.0 GB");
  assert.equal(l10n.wtAtRisk(1, false), "1 ignored file only here");
  assert.equal(l10n.wtAtRisk(50, true), "50+ ignored files only here");
});
