import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { dropPluginFile, MAX_DROP_BYTES, safeDropName } from "./pluginDrops.ts";

test("a dropped file's name can never leave the dropped folder", () => {
  assert.equal(safeDropName("../../etc/passwd"), "passwd");
  assert.equal(safeDropName("..\\..\\Windows\\win.ini"), "win.ini");
  assert.equal(safeDropName(".."), "file");
  assert.equal(safeDropName("/"), "file");
  assert.equal(safeDropName(".hidden"), "hidden");
  assert.equal(safeDropName("a<b>:c|d?e*.png"), "abcde.png");
  assert.equal(safeDropName("nul.txt"), "_nul.txt");
  assert.equal(safeDropName("beach.png"), "beach.png");
  assert.equal(safeDropName(`${"x".repeat(300)}.jpeg`).length, 120);
  assert.ok(safeDropName(`${"x".repeat(300)}.jpeg`).endsWith(".jpeg"));
});

test("a drop writes a new file into dropped/ and never over one there", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "cs-drop-"));
  try {
    const bytes = new Uint8Array([1, 2, 3]);
    assert.equal(await dropPluginFile(workspace, "beach.png", bytes), "beach.png");
    assert.equal(await dropPluginFile(workspace, "beach.png", new Uint8Array([4])), "beach 2.png");
    assert.equal(await dropPluginFile(workspace, "../beach.png", new Uint8Array([5])), "beach 3.png");
    assert.deepEqual((await readdir(join(workspace, "dropped"))).sort(), ["beach 2.png", "beach 3.png", "beach.png"]);
    assert.deepEqual([...(await readFile(join(workspace, "dropped", "beach.png")))], [1, 2, 3]);
    assert.deepEqual(await readdir(workspace), ["dropped"]);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("a drop is refused for a relative workspace, a missing one, or too many bytes", async () => {
  assert.equal(await dropPluginFile("relative/ws", "a.png", new Uint8Array([1])), null);
  assert.equal(await dropPluginFile(join(tmpdir(), "cs-no-such-workspace-x9"), "a.png", new Uint8Array([1])), null);
  assert.equal(await dropPluginFile(tmpdir(), "a.png", "not bytes"), null);
  assert.equal(await dropPluginFile(tmpdir(), "a.png", new Uint8Array(MAX_DROP_BYTES + 1)), null);
});
