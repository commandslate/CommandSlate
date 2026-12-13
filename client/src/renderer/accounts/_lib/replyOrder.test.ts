import assert from "node:assert/strict";
import { test } from "node:test";

import { outdated } from "./replyOrder.ts";

test("a poll sent before a switch and answered after it is older news", () => {
  // The switch (ask 2) answered first at revision 8; the poll (ask 1) lands after, from before it.
  assert.equal(outdated({ sent: 1, revision: 7 }, { sent: 2, revision: 8 }), true);
  assert.equal(outdated({ sent: 1, revision: 8 }, { sent: 2, revision: 8 }), true);
});

test("a reply to a later ask is taken, whatever its revision", () => {
  assert.equal(outdated({ sent: 3, revision: 8 }, { sent: 2, revision: 8 }), false);
  // An engine that started again counts its revisions from nothing.
  assert.equal(outdated({ sent: 3, revision: 0 }, { sent: 2, revision: 8 }), false);
});

test("a reply to an earlier ask that saw a later change is taken", () => {
  assert.equal(outdated({ sent: 1, revision: 9 }, { sent: 2, revision: 8 }), false);
});
