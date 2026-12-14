import assert from "node:assert/strict";
import { test } from "node:test";

import { mirrorScript, NavSync, QUIET_MS, readScroll, SCROLL_MARK, sameUrl, scrollToScript } from "./sync.ts";

const ids = ["a", "b", "c"];

/** A sync whose clock the test moves, with every frame's first page loaded and settled long ago. */
function settledSync(url: string) {
  const clock = { t: 0 };
  const sync = new NavSync(url, () => clock.t);
  for (const id of ids) {
    sync.arrived(id, url, ids);
    sync.settled(id);
  }
  clock.t += QUIET_MS + 1;
  return { sync, clock };
}

test("a link followed in one frame sends the others there, once", () => {
  const { sync } = settledSync("http://x/");
  assert.deepEqual(sync.arrived("a", "http://x/next", ids), ["b", "c"]);
  assert.equal(sync.url, "http://x/next");
  // The followers arriving there send no one anywhere.
  assert.deepEqual(sync.arrived("b", "http://x/next", ids), []);
  assert.deepEqual(sync.arrived("c", "http://x/next", ids), []);
});

test("a follower redirected elsewhere keeps its own page, so two frames never bounce each other", () => {
  const { sync } = settledSync("http://x/");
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

test("a frame's first page is its own: an app rewriting its address as it boots sends no one anywhere", () => {
  const clock = { t: 0 };
  const sync = new NavSync("http://x/app", () => clock.t);
  // Every frame mounts on the start page; one app adds ?tab=1 before the others are even up.
  assert.deepEqual(sync.arrived("a", "http://x/app", ids), []);
  assert.deepEqual(sync.arrived("a", "http://x/app?tab=1", ids, true), []);
  assert.deepEqual(sync.arrived("b", "http://x/app", ids), []);
  sync.settled("a");
  // Just after its load stops, the app tidies its address again: still its own.
  clock.t += 100;
  assert.deepEqual(sync.arrived("a", "http://x/app?tab=1&v=2", ids, true), []);
  assert.equal(sync.url, "http://x/app");
});

test("a query-only change in one frame is mirrored in place in the others, and their echoes go nowhere", () => {
  const { sync, clock } = settledSync("http://x/list");
  // a's app pushes ?sort=name: b and c mirror it (no load), and nobody is loading.
  assert.deepEqual(sync.arrived("a", "http://x/list?sort=name", ids, true), ["b", "c"]);
  assert.equal(sync.url, "http://x/list?sort=name");
  // Their routers answer the popstate with the same address, or a tidied one: neither moves anyone.
  assert.deepEqual(sync.arrived("b", "http://x/list?sort=name", ids, true), []);
  assert.deepEqual(sync.arrived("c", "http://x/list/?sort=name&page=1", ids, true), []);
  assert.ok(sync.isFollowing("b"));
  // Once quiet, a change of b's own leads again, mirrored in a and c.
  clock.t += QUIET_MS + 1;
  assert.equal(sync.isFollowing("b"), false);
  assert.deepEqual(sync.arrived("b", "http://x/list?sort=date", ids, true), ["a", "c"]);
});

test("frames whose apps each rewrite the address their own way never ping-pong", () => {
  const { sync, clock } = settledSync("http://x/");
  const sent: string[][] = [];
  // a moves; each mirrored frame's router answers with an address of its own, over and over.
  sent.push(sync.arrived("a", "http://x/?q=1", ids, true));
  for (let i = 0; i < 10; i++) {
    clock.t += 50;
    sent.push(sync.arrived("b", `http://x/?q=1&b=${i}`, ids, true));
    sent.push(sync.arrived("c", `http://x/?q=1&c=${i}`, ids, true));
  }
  assert.deepEqual(sent.filter((s) => s.length > 0), [["b", "c"]]);
});

test("a cross-document load still sends every other frame to load it, even during a quiet spell", () => {
  const { sync } = settledSync("http://x/");
  sync.arrived("a", "http://x/?q=1", ids, true);
  // b was just mirrored, but a link it follows to a new document leads.
  assert.deepEqual(sync.arrived("b", "http://x/other", ids), ["a", "c"]);
  assert.ok(sync.isFollowing("a") && sync.isFollowing("c"));
});

test("the same page is the same address however its query or trailing slash is written", () => {
  assert.ok(sameUrl("http://x/a?b=2&a=1", "http://x/a/?a=1&b=2"));
  assert.ok(sameUrl("http://x/?", "http://x/"));
  assert.ok(sameUrl("http://x/#", "http://x/"));
  assert.equal(sameUrl("http://x/a?a=1", "http://x/a?a=2"), false);
  assert.equal(sameUrl("http://x/a#one", "http://x/a#two"), false);
  assert.equal(sameUrl("http://x/a", "http://y/a"), false);
  assert.equal(sameUrl("not a url", "also not"), false);
});

test("the mirror script moves the page in place and never loads", () => {
  const script = mirrorScript('http://x/?q="1"');
  assert.ok(script.includes(JSON.stringify('http://x/?q="1"')));
  assert.ok(script.includes("history.pushState") && script.includes("popstate"));
  assert.equal(/location\.(assign|replace|href\s*=)|reload\(/.test(script), false);
});

test("scroll is shared as a fraction of the way down, read only from the sync's own lines", () => {
  assert.equal(readScroll(`${SCROLL_MARK} 0.2500`), 0.25);
  assert.equal(readScroll(`${SCROLL_MARK} 3`), 1);
  assert.equal(readScroll("hello 0.5"), null);
  assert.equal(readScroll(`${SCROLL_MARK} nope`), null);
  assert.ok(scrollToScript(2).includes("(1)"));
});
