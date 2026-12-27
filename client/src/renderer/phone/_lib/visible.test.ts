import assert from "node:assert/strict";
import { test } from "node:test";

import { hasHidden, visible } from "./visible.ts";

test("a character that hides or reorders a command is written out", () => {
  assert.equal(visible("rm \u202Etxt.exe"), "rm \\u202Etxt.exe");
  assert.equal(visible("ls\u200B -a\r"), "ls\\u200B -a\\u000D");
  assert.equal(visible("a\u{E0041}"), "a\\uE0041");
  for (const plain of ["make test\n\tdone", "écho '日本' 🙂"]) assert.equal(hasHidden(plain), false, plain);
});
