import assert from "node:assert/strict";
import test from "node:test";

import { fileMode, isShownPath } from "./fileMode.ts";

test("only a chat's own shown folder is read, and the folder an older chat kept its files in", () => {
  const shown = (path: string) => isShownPath(path.split("/"));
  assert.ok(shown("acme/threads/t-1/shown/Settings-mock-up.html"));
  assert.ok(shown("acme/threads/t-1/shown/Settings-mock-up/assets/app.css"));
  assert.ok(shown("acme/team/mate-1/shown/flow.mmd"));
  assert.ok(shown("acme/shown/notes.md"));
  assert.ok(shown("acme/repos/acme-web-1a2b3c4d/artifacts/notes.md"));
  // The folder itself, a thread's other files and anything beside them are not.
  assert.ok(!shown("acme/threads/t-1/shown"));
  assert.ok(!shown("acme/threads/t-1/scratch/mock.html"));
  assert.ok(!shown("acme/threads/t-1/panes/shown/mcp.json"));
  assert.ok(!shown("acme/threads.json"));
  assert.ok(!shown("shown/notes.md"));
});

test("a Mermaid file is a diagram, whatever the case of its extension", () => {
  assert.equal(fileMode("/shown/flow.mmd"), "mermaid");
  assert.equal(fileMode("/shown/flow.mermaid"), "mermaid");
  assert.equal(fileMode("C:\\shown\\Flow.MMD"), "mermaid");
});

test("a name that only looks like one is not", () => {
  assert.equal(fileMode("/shown/.mmd"), "unknown");
  assert.equal(fileMode("/shown/flow.mmd.txt"), "text");
  assert.equal(fileMode("/shown/mmd"), "unknown");
});
