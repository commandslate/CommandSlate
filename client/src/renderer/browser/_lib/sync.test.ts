import assert from "node:assert/strict";
import { test } from "node:test";

import { NavSync, readScroll, SCROLL_MARK, scrollToScript } from "./sync.ts";

const ids = ["a", "b", "c"];

test("a link followed in one frame sends the others there, once", () => {
  const sync = new NavSync("http://x/");
  assert.deepEqual(sync.arrived("a", "http://x/next", ids), ["b", "c"]);
  assert.equal(sync.url, "http://x/next");
  // The followers arriving there send no one anywhere.
  assert.deepEqual(sync.arrived("b", "http://x/next", ids), []);
  assert.deepEqual(sync.arrived("c", "http://x/next", ids), []);
});

test("a follower redirected elsewhere keeps its own page, so two frames never bounce each other", () => {
  const sync = new NavSync("http://x/");
  sync.arrived("a", "http://x/page", ids);
  // b's site sends phones to m.x; while b follows, that is b's own business.
  assert.deepEqual(sync.arrived("b", "http://m.x/page", ids), []);
  assert.equal(sync.url, "http://x/page");
  sync.settled("b");
  // Once settled, a link b follows leads again.
  assert.deepEqual(sync.arrived("b", "http://m.x/other", ids), ["a", "c"]);
});

test("an address typed in moves every frame; the frame it came from is spared", () => {
  const sync = new NavSync("");
  assert.deepEqual(sync.go("http://y/", ids), ids);
  assert.ok(ids.every((id) => sync.isFollowing(id)));
  assert.deepEqual(sync.go("http://z/", ids, "c"), ["a", "b"]);
  sync.forget("a");
  assert.equal(sync.isFollowing("a"), false);
});

test("scroll is shared as a fraction of the way down, read only from the sync's own lines", () => {
  assert.equal(readScroll(`${SCROLL_MARK} 0.2500`), 0.25);
  assert.equal(readScroll(`${SCROLL_MARK} 3`), 1);
  assert.equal(readScroll("hello 0.5"), null);
  assert.equal(readScroll(`${SCROLL_MARK} nope`), null);
  assert.ok(scrollToScript(2).includes("(1)"));
});
