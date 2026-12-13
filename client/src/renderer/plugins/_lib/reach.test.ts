import assert from "node:assert/strict";
import { test } from "node:test";

import type { PluginManifest } from "../../../shared/plugins.ts";
import { reachesFurther } from "./reach.ts";

const plugin = (extra: Partial<PluginManifest> = {}): PluginManifest => ({ format: "commandslate.plugin/1", id: "m", name: "M", version: "1", ...extra });

test("an agent's update goes in unasked only when it reaches no further", () => {
  const was = plugin({ permissions: { hosts: ["api.a.com"], threads: "read", themes: true }, contributes: { agentTools: [{ name: "t", description: "", inputSchema: {} }], hooks: ["thread.creating"] } });
  assert.equal(reachesFurther(was, was), false);
  assert.equal(reachesFurther(was, plugin({ version: "2" })), false);
  assert.equal(reachesFurther(was, plugin({ ...was, permissions: { ...was.permissions, hosts: ["api.a.com", "api.b.com"] } })), true);
  assert.equal(reachesFurther(was, plugin({ ...was, permissions: { ...was.permissions, threads: "write" } })), true);
  assert.equal(reachesFurther(was, plugin({ ...was, permissions: { ...was.permissions, files: true } })), true);
  assert.equal(reachesFurther(was, plugin({ ...was, permissions: { ...was.permissions, secrets: true } })), true);
  assert.equal(reachesFurther(was, plugin({ ...was, permissions: { ...was.permissions, data: "read" } })), true);
  assert.equal(reachesFurther(was, plugin({ ...was, contributes: { ...was.contributes, agentTools: [{ name: "u", description: "", inputSchema: {} }] } })), true);
  assert.equal(reachesFurther(was, plugin({ ...was, contributes: { ...was.contributes, cards: true } })), true);
});
