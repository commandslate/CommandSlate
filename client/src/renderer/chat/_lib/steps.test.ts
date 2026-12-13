import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChatMessage } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { closesRequestTurn, requestView, verbOf } from "./steps.ts";

const step = (tool: string, text: string, resolvedAt?: number): ChatMessage => ({ id: `${tool}-${text}`, seq: 1, kind: "tool", tool, text, detail: "npm test", at: 1000, resolvedAt });

test("a command with no result yet reads as running; once it returns, and any other step, as the engine words it", () => {
  assert.equal(verbOf(step("Bash", "Ran a command")), l10n.chatWork.running);
  assert.equal(verbOf(step("Bash", "Ran a command", 2000)), "Ran a command");
  assert.equal(verbOf(step("Read", "Read a file")), "Read a file");
});

test("a turn's last reply offers the Pull requests tab when the turn used a request tool, and only then", () => {
  const said = (id: string, kind: ChatMessage["kind"], tool?: string): ChatMessage => ({ id, seq: 1, kind, text: id, at: 1000, ...(tool ? { tool } : {}) });
  const chat = [
    said("u1", "user"),
    said("t1", "tool", "mcp__commandslate-mcp__merge_pull_requests"),
    said("a1", "assistant"),
    said("t2", "tool", "mcp__commandslate-mcp__pull_requests"),
    said("a2", "assistant"),
    said("u2", "user"),
    said("t3", "tool", "Bash"),
    said("a3", "assistant"),
  ];
  assert.equal(closesRequestTurn(chat, "a2"), true);
  // Not its turn's last reply.
  assert.equal(closesRequestTurn(chat, "a1"), false);
  // A turn with no request tool.
  assert.equal(closesRequestTurn(chat, "a3"), false);
  assert.equal(closesRequestTurn(chat, "gone"), false);
});

test("a request turn offers Pull requests once one is open, else Checks once there are checks or a CI config, else nothing", () => {
  const none = { repos: [], mergeRequests: [] };
  assert.equal(requestView(undefined), null);
  // Pushed with no CI config and no checks: nothing to look at yet.
  assert.equal(requestView(none), null);
  assert.equal(requestView({ ...none, configured: ["web"] }), "checks");
  assert.equal(requestView({ ...none, repos: [{ repo: "web", branch: "b", checks: [] }] }), "checks");
  assert.equal(requestView({ ...none, configured: ["web"], mergeRequests: [{ repo: "web", merged: false, saysMergeRequest: true, number: 3 }] }), "prs");
});
