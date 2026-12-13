import assert from "node:assert/strict";
import { test } from "node:test";

import { steady } from "./steady.ts";

test("a list that grew at the end keeps every object it had", () => {
  const prev = [
    { id: "a", text: "one" },
    { id: "b", text: "two" },
  ];
  const next = [{ ...prev[0]! }, { ...prev[1]! }, { id: "c", text: "three" }];
  const out = steady(prev, next);
  assert.equal(out[0], prev[0]);
  assert.equal(out[1], prev[1]);
  assert.equal(out[2], next[2]);
});

test("a list that gained a head still lines its elements up by id", () => {
  const prev = [
    { id: "b", text: "two" },
    { id: "c", text: "three" },
  ];
  const next = [{ id: "a", text: "one" }, { ...prev[0]! }, { ...prev[1]! }];
  const out = steady(prev, next);
  assert.equal(out[0], next[0]);
  assert.equal(out[1], prev[0]);
  assert.equal(out[2], prev[1]);
});

test("the same list is the list it was, and a moved element is its new self", () => {
  const prev = [{ id: "a", text: "one" }, { id: "b", text: "two" }, "plain"];
  assert.equal(steady(prev, [{ id: "a", text: "one" }, { id: "b", text: "two" }, "plain"]), prev);
  const moved = steady(prev, [{ id: "a", text: "one" }, { id: "b", text: "2" }, "plain"]);
  assert.notEqual(moved, prev);
  assert.equal(moved[0], prev[0]);
  assert.deepEqual(moved[1], { id: "b", text: "2" });
});

test("where nothing of the old one is kept, the new list and object are handed back as they are", () => {
  const prev = [{ id: "a", text: "one", n: 1 }];
  const changed = { id: "a", text: "two", n: 1 };
  const next = [changed];
  assert.equal(steady(prev, next), next);
  assert.equal(steady(prev[0], changed), changed);
  // An object that keeps one of the old parts is a new one.
  const kept = steady({ id: "a", tags: ["x"], text: "one" }, { id: "a", tags: ["x"], text: "two" });
  assert.deepEqual(kept, { id: "a", tags: ["x"], text: "two" });
});

test("elements without ids line up by position", () => {
  const prev = [{ n: 1 }, { n: 2 }];
  const out = steady(prev, [{ n: 1 }, { n: 3 }]);
  assert.equal(out[0], prev[0]);
  assert.deepEqual(out[1], { n: 3 });
});
