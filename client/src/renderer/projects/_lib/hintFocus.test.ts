import assert from "node:assert/strict";
import { test } from "node:test";

import { HINT_FOCUS_IDLE, hintFocus, type HintFocus, type HintFocusEvent } from "./hintFocus.ts";

const run = (...events: HintFocusEvent[]): HintFocus => events.reduce(hintFocus, HINT_FOCUS_IDLE);

test("the box focusing itself as it opens keeps the hint", () => {
  assert.equal(run({ kind: "auto", already: false }, { kind: "focus" }).engaged, false);
});

test("the operator focusing the box stops the hint", () => {
  assert.equal(run({ kind: "focus" }).engaged, true);
  assert.equal(run({ kind: "pointer" }, { kind: "focus" }).engaged, true);
});

test("a click into the self-focused box stops the hint", () => {
  assert.equal(run({ kind: "auto", already: false }, { kind: "focus" }, { kind: "pointer" }).engaged, true);
});

test("blurring brings the hint back", () => {
  assert.deepEqual(run({ kind: "focus" }, { kind: "blur", windowLeft: false }), HINT_FOCUS_IDLE);
});

test("the box focusing itself while focused waits for no focus event", () => {
  const s = run({ kind: "focus" }, { kind: "auto", already: true });
  assert.equal(s.engaged, true);
  assert.equal(hintFocus(s, { kind: "blur", windowLeft: false }).auto, false);
  assert.equal(run({ kind: "auto", already: true }, { kind: "focus" }).engaged, true);
});

test("coming back to the window keeps whichever focus the box had", () => {
  const away = (...before: HintFocusEvent[]) => run(...before, { kind: "blur", windowLeft: true }, { kind: "focus" }).engaged;
  assert.equal(away({ kind: "auto", already: false }, { kind: "focus" }), false);
  assert.equal(away({ kind: "focus" }), true);
});
