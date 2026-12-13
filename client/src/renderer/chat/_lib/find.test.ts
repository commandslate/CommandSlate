import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChatMessage } from "../../../engine/wire.ts";
import { findInMessages, sameHits } from "./find.ts";
import { stepKind } from "./steps.ts";

const msg = (id: string, text: string, more: Partial<ChatMessage> = {}): ChatMessage => ({ id, seq: 0, kind: "assistant", text, at: 0, ...more });

test("a reread of a growing chat that finds the same matches says so, so the view is left where it is", () => {
  const chat = [msg("a", "the needle"), msg("b", "no match")];
  const first = findInMessages(chat, "needle");
  const grown = findInMessages([...chat, msg("c", "still none")], "needle");
  assert.notEqual(first, grown);
  assert.ok(sameHits(first, grown));
  assert.ok(!sameHits(first, findInMessages([...chat, msg("c", "a needle")], "needle")));
  assert.ok(!sameHits(first, findInMessages([msg("a", "the needle, needle")], "needle")));
});

test("a step's kind is worked out once per message, and a step that moved is read afresh", () => {
  const step = msg("s", "Ran a command", { kind: "tool", tool: "Bash" });
  assert.equal(stepKind(step), "shell");
  assert.equal(stepKind(step), "shell");
  // The same step as the engine sends it again, now named for its editor: a new object, a new kind.
  assert.equal(stepKind({ ...step, tool: "mcp__ide__Edit" }), "edit");
});
