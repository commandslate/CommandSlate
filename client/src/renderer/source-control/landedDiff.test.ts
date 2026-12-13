import assert from "node:assert/strict";
import { test } from "node:test";

import type { ThreadLanding } from "../../engine/wire.ts";
import { hidesLandedFiles, landedInto } from "./landedDiff.ts";

const landing = (dir: string, into: string): ThreadLanding => ({ dir, in: into, repo: "app" });

test("a landed branch reads as merged into its own base, by its branch name", () => {
  const landings = [landing("/wt/app", "origin/main")];
  assert.equal(landedInto(landings, { path: "/wt/app", base: "develop" }), "develop");
  assert.equal(landedInto(landings, { path: "/wt/app", base: "origin/main" }), "main");
  assert.equal(landedInto(landings, { path: "/wt/app", base: "refs/heads/trunk" }), "trunk");
});

test("without a base on the checkout, where it landed names it", () => {
  assert.equal(landedInto([landing("/wt/app", "origin/main")], { path: "/wt/app" }), "main");
});

test("a checkout whose work has not landed is not merged", () => {
  assert.equal(landedInto(undefined, { path: "/wt/app", base: "main" }), null);
  assert.equal(landedInto([], { path: "/wt/app", base: "main" }), null);
  // Another repo of the thread landed; this one did not.
  assert.equal(landedInto([landing("/wt/api", "main")], { path: "/wt/app", base: "main" }), null);
});

test("the files hide behind Show anyway only while nothing new is there to see", () => {
  assert.equal(hidesLandedFiles("main", 0, "all", false), true);
  assert.equal(hidesLandedFiles("main", 0, "committed", false), true);
  assert.equal(hidesLandedFiles("main", 0, "all", true), false, "Show anyway shows them");
  assert.equal(hidesLandedFiles("main", 2, "all", false), false, "new uncommitted work shows");
  assert.equal(hidesLandedFiles("main", 0, "uncommitted", false), false);
  assert.equal(hidesLandedFiles(null, 0, "all", false), false, "not landed: files as ever");
});
