import assert from "node:assert/strict";
import { test } from "node:test";

import { mergeTargets } from "./mergeTargets.ts";

test("the default comes first, then the newest, without the branch itself or origin/HEAD", () => {
  const refs = ["origin", "origin/HEAD", "origin/release/3.1", "origin/feature/rate-limits", "origin/main", "origin/develop", ""].join("\n");
  assert.deepEqual(mergeTargets(refs, "origin/main\n", "feature/rate-limits"), [
    { name: "main", isDefault: true },
    { name: "release/3.1", isDefault: false },
    { name: "develop", isDefault: false },
  ]);
});

test("with no default known the order is the newest first", () => {
  assert.deepEqual(mergeTargets("origin/develop\norigin/main", "", undefined), [
    { name: "develop", isDefault: false },
    { name: "main", isDefault: false },
  ]);
});
