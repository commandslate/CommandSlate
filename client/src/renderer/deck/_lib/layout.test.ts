import assert from "node:assert/strict";
import { test } from "node:test";

import { close, drop, groupOf, groups, lead, onTopEdge, resize, show, weights, type Group, type Layout, type Node, type Split } from "./layout.ts";

const group = (surface: "files" | "browser"): Group => groupOf([surface], surface) as Group;

/** Explorer and Browser side by side, the Terminal under the Browser. */
function deck(): Layout {
  const files = group("files");
  const browser = group("browser");
  return drop(drop({ kind: "split", across: true, children: [files, browser] }, "terminal", browser.id, "bottom"), "git", files.id, "middle");
}

test("a split shares its room evenly until a seam is dragged", () => {
  const split = deck() as Split;
  assert.deepEqual(weights(split), [1, 1]);
  const sized = resize(split, [], [3, 1]) as Split;
  assert.deepEqual(weights(sized), [3, 1]);
  assert.deepEqual(weights(resize(sized, [], null) as Split), [1, 1]);
});

test("a split inside another is sized by its path", () => {
  const sized = resize(deck(), [1], [1, 2]) as Split;
  assert.deepEqual(weights(sized.children[1] as Split), [1, 2]);
  assert.deepEqual(weights(sized), [1, 1]);
});

test("the sizes stay while the parts do, and go when one comes or goes", () => {
  const sized = resize(deck(), [], [3, 1]);
  assert.deepEqual(weights(show(sized, "git") as Split), [3, 1], "a tab brought to the front keeps them");
  assert.deepEqual(weights(close(sized, "terminal") as Split), [3, 1], "a part's inner split going keeps them");
  assert.equal(close(close(sized, "browser"), "terminal")?.kind, "group", "one part left is no split");
});

/** Every group's path from the root, walked the way the deck renders it, with whether it is on the top edge. */
function topEdges(root: Node): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const walk = (node: Node, path: number[]) => {
    if (node.kind === "group") out[node.active] = onTopEdge(path, root);
    else node.children.forEach((c, i) => walk(c, [...path, i]));
  };
  walk(root, []);
  return out;
}

const tile = (surface: "files" | "browser" | "git" | "terminal" | "checks"): Group => groupOf([surface], surface) as Group;

test("a lone group is on the top edge", () => {
  assert.deepEqual(topEdges(tile("files")), { files: true });
});

test("side by side, every group is on the top edge", () => {
  assert.deepEqual(topEdges({ kind: "split", across: true, children: [tile("browser"), tile("checks"), tile("files")] }), { browser: true, checks: true, files: true });
});

test("stacked, only the first group is on the top edge", () => {
  assert.deepEqual(topEdges({ kind: "split", across: false, children: [tile("browser"), tile("checks"), tile("files")] }), { browser: true, checks: false, files: false });
});

test("a stack inside a column keeps only its first group at the top", () => {
  const root: Node = { kind: "split", across: true, children: [tile("files"), { kind: "split", across: false, children: [tile("browser"), tile("terminal")] }] };
  assert.deepEqual(topEdges(root), { files: true, browser: true, terminal: false });
});

test("groups side by side in a stack's lower row are none of them on the top edge", () => {
  const root: Node = { kind: "split", across: false, children: [tile("git"), { kind: "split", across: true, children: [tile("browser"), tile("checks")] }] };
  assert.deepEqual(topEdges(root), { git: true, browser: false, checks: false });
});

test("the paths are the layout's own, as a drop builds it", () => {
  // Explorer and Browser side by side, the Terminal dropped under the Browser.
  const root = deck() as Split;
  assert.deepEqual(root.children.map((c) => c.kind), ["group", "split"]);
  assert.deepEqual(topEdges(root), { git: true, browser: true, terminal: false });
  const browser = groups(root).find((g) => g.active === "browser")!;
  assert.equal((root.children[1] as Split).children[0], browser, "the Browser is at [1, 0]");
  assert.equal(onTopEdge([1, 0], root), true);
  assert.equal(onTopEdge([1, 1], root), false, "the Terminal under it");
  assert.equal(onTopEdge([2], root), false, "no node there");
  assert.equal(onTopEdge([0, 0], root), false, "past a group");
  assert.equal(onTopEdge([], null), false, "an empty deck");
});

test("a tab led moves to the start of its strip, the others in their order and the front tab kept", () => {
  const strip = groupOf(["git", "files", "turns", "browser:tab-2", "checks"], "files");
  const led = lead(strip, "browser:tab-2") as Group;
  assert.deepEqual(led.tabs, ["browser:tab-2", "git", "files", "turns", "checks"]);
  assert.equal(led.active, "files");
});

test("a tab led moves only within its own group", () => {
  const left = groupOf(["files", "git"], "files") as Group;
  const right = groupOf(["turns", "checks", "browser"], "turns") as Group;
  const led = lead({ kind: "split", across: true, children: [left, right], sizes: [2, 1] }, "browser") as Split;
  assert.deepEqual(groups(led).map((g) => g.tabs), [["files", "git"], ["browser", "turns", "checks"]]);
  assert.deepEqual(led.sizes, [2, 1], "the split keeps its sizes");
});

test("a tab leading already, or not open, leaves the layout as it was", () => {
  const strip = groupOf(["browser", "files"], "files");
  assert.equal(lead(strip, "browser"), strip);
  assert.equal(lead(strip, "git"), strip);
  assert.equal(lead(null, "browser"), null);
});
