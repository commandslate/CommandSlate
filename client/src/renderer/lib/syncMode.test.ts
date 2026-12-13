import assert from "node:assert/strict";
import { test } from "node:test";

import { syncMode } from "./syncMode.ts";

const all = ["sync1", "sync2", "settle1"];

test("a catch-up with Keep repos up to date off only fetches and never settles", () => {
  assert.deepEqual(syncMode(all, true, false), { fetchOnly: true, settles: false });
});

test("a catch-up on an engine that cannot fetch without moving anything is skipped when the setting is off", () => {
  assert.equal(syncMode(["sync1", "settle1"], true, false), null);
});

test("with the setting on, or after a merge, it syncs and settles as before", () => {
  assert.deepEqual(syncMode(all, true, true), { fetchOnly: false, settles: true });
  assert.deepEqual(syncMode(all, false, false), { fetchOnly: false, settles: true });
  assert.deepEqual(syncMode(["sync1"], false, true), { fetchOnly: false, settles: false });
  assert.equal(syncMode([], false, true), null, "no sync1, no sync");
});
