import assert from "node:assert/strict";
import { test } from "node:test";

import { inSpace, rank, type Item } from "./rank.ts";

const run = () => {};
const row = (id: string, kind: Item["kind"], label: string, spaceDir?: string): Item => ({ id, kind, label, icon: null, spaceDir, run });
const space = (dir: string, label: string): Item => ({ id: `space:${dir}`, kind: "space", label, icon: null, scope: { dir, label, tile: null } });

const ITEMS = [
  row("thread:1", "thread", "Clean up the cache", "/cs"),
  row("thread:2", "thread", "Commit the docs", "/other"),
  row("command:close", "command", "Close tab"),
  space("/cs", "CommandSlate"),
  space("/other", "Acme"),
];

test("a space that starts with what was typed is listed above everything else", () => {
  assert.deepEqual(
    rank(ITEMS, "c", []).map((item) => item.id),
    ["space:/cs", "thread:1", "thread:2", "command:close", "space:/other"],
  );
});

test("a space that only holds the letters somewhere ranks below a row whose name starts with them", () => {
  assert.deepEqual(
    rank(ITEMS, "cle", []).map((item) => item.id),
    ["thread:1", "space:/cs", "command:close"],
  );
});

test("an empty box leaves the spaces out", () => {
  assert.ok(rank(ITEMS, "", []).every((item) => item.kind !== "space"));
});

test("a search narrowed to a space lists only that space's rows", () => {
  assert.deepEqual(
    rank(inSpace(ITEMS, "/cs"), "c", []).map((item) => item.id),
    ["thread:1"],
  );
});
