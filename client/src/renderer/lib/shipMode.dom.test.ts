import "../test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import type { ThreadRecord } from "../../engine/wire.ts";
import { shipMark, shipOf, shipServed } from "../store.ts";

const thread = (id: string, extra: Partial<ThreadRecord> = {}) => ({ id, createdAt: "2026-12-11T10:00:00Z", ...extra }) as ThreadRecord;

test("no setting is Push guard, and the merge box only counts on Auto-push", () => {
  assert.deepEqual(shipOf(thread("t-1"), []), { mode: "guard", merge: false });
  assert.deepEqual(shipOf(thread("t-1", { ship: { mode: "auto", merge: true } }), []), { mode: "auto", merge: true });
  assert.deepEqual(shipOf(thread("t-1", { ship: { mode: "guard", merge: true } }), []), { mode: "guard", merge: false });
});

test("a sub-thread ships as its coordinator does, whatever its own record says", () => {
  const lead = thread("t-1", { coordinator: true, ship: { mode: "auto", merge: false } });
  const sub = thread("t-2", { parentId: "t-1", ship: { mode: "guard", merge: false } });
  assert.deepEqual(shipOf(sub, [lead, sub]), { mode: "auto", merge: false });
  assert.deepEqual(shipOf(sub, [sub]), { mode: "guard", merge: false }, "a coordinator out of sight is the guard");
});

test("only Auto-push marks a row", () => {
  assert.equal(shipMark(thread("t-1")), undefined);
  assert.equal(shipMark(thread("t-1", { ship: { mode: "auto", merge: false } })), "auto");
  assert.equal(shipMark(thread("t-1", { ship: { mode: "auto", merge: true } })), "autoMerge");
});

test("an engine without ship1 has no chip", () => {
  assert.equal(shipServed(undefined), false);
  assert.equal(shipServed(["wset1"]), false);
  assert.equal(shipServed(["wset1", "ship1"]), true);
});
