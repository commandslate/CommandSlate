import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChatNotice as Notice, ChatNoticeServer as NoticeServer } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { carriesOn, formatResetTime, mcpHeadline, settled, toolsActions } from "./noticeCopy.ts";

const words = l10n.chatNotices;

const row = (name: string, more: Partial<NoticeServer> = {}): NoticeServer => ({ name, label: name, needsAuth: true, managed: true, canSignIn: true, ...more });
const tools = (more: Partial<Notice>): Notice => ({ id: "workspace-tools", kind: "workspaceTools", ...more });

test("the tools notice says what to do, as WorkspaceToolsReport does", () => {
  assert.deepEqual(toolsActions(tools({ state: "absent", source: "notFound" })), [words.toolsRelayNotFound]);
  assert.deepEqual(toolsActions(tools({ state: "absent", source: "bundledExe", configPath: "/c.json" })), [words.toolsRegisteredIn("/c.json")]);
  assert.deepEqual(toolsActions(tools({ state: "absent", source: "bundledExe" })), [words.toolsNoServerReported]);
  assert.deepEqual(toolsActions(tools({ state: "failed", source: "bundledExe" })), [words.toolsRegisteredDidNotStart(words.toolsReportedNotConnected)]);
  assert.deepEqual(toolsActions(tools({ state: "failed", source: "notFound", reportedStatus: "x" })), [words.toolsReportedAs("x")]);
});

test("the sign-in headline counts what there is to do", () => {
  assert.equal(mcpHeadline([row("a"), row("b")]), words.mcpNeedSigningIn(2));
  assert.equal(mcpHeadline([row("a", { signIn: { phase: "connected" } }), row("b")]), words.mcpNeedSigningIn(1));
  assert.equal(mcpHeadline([row("a", { signIn: { phase: "connected" } })]), words.mcpAllSignedIn);
  assert.equal(mcpHeadline([row("a", { managed: false })]), words.mcpNotSignedIn(1));
  assert.equal(mcpHeadline([row("a", { needsAuth: false }), row("b", { needsAuth: false })]), words.mcpNotWorking(2));
  assert.equal(mcpHeadline([row("a", { managed: false }), row("b", { needsAuth: false })]), words.mcpUnavailable(2));
});

test("a card carries on until it settles", () => {
  assert.equal(carriesOn({ status: "reached", phase: "open" }), true);
  assert.equal(carriesOn({ status: "reached", phase: "waiting" }), true);
  assert.equal(carriesOn({ status: "reached", phase: "switched" }), false);
  assert.equal(carriesOn(undefined), false);
  assert.equal(settled({ status: "reached", phase: "resumed" }), true);
  assert.equal(settled({ status: "reached", phase: "open" }), false);
});

test("the reset time names the day when it is not today", () => {
  const now = new Date(2026, 10, 27, 9, 0).getTime();
  assert.equal(formatResetTime(new Date(2026, 10, 27, 16, 12).getTime(), now), "4:12 PM");
  assert.equal(formatResetTime(new Date(2026, 10, 27, 0, 5).getTime(), now), "12:05 AM");
  assert.equal(formatResetTime(new Date(2026, 10, 28, 12, 0).getTime(), now), "Sat 12:00 PM");
});
