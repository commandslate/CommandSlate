import assert from "node:assert/strict";
import { test } from "node:test";

import { anchorOf, guesser, GUESS, kindOf, offsets, range, restore } from "./virtual.ts";
import { countOf, findInMessages, hitOf } from "./find.ts";
import type { ChatMessage } from "../../../engine/wire.ts";

const keysOf = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `r${from + i}`);

/**
 * The scroller as the timeline drives it: rows with real heights, measured
 * once drawn, and the view's top kept where its anchor row puts it.
 */
class Scroller {
  keys: string[];
  readonly real: (key: string) => number;
  readonly height = 600;
  readonly gap = 16;
  heights = new Map<string, number>();
  top = 0;
  constructor(keys: string[], real: (key: string) => number) {
    this.keys = keys;
    this.real = real;
  }
  tops = () => offsets(this.keys, this.heights, this.gap);
  /** Draws the rows in view and measures them, as the ResizeObserver does, keeping the anchor. */
  draw() {
    for (let pass = 0; pass < 5; pass++) {
      const anchor = anchorOf(this.keys, this.tops(), this.top);
      const { start, end } = range(this.tops(), this.top, this.height);
      let moved = false;
      for (const key of this.keys.slice(start, end)) {
        if (this.heights.get(key) !== this.real(key)) {
          this.heights.set(key, this.real(key));
          moved = true;
        }
      }
      if (!moved) return;
      if (anchor) this.top = restore(this.keys, this.tops(), anchor) ?? this.top;
    }
  }
  /** Where row [key] is on screen. */
  at = (key: string) => this.tops()[this.keys.indexOf(key)]! - this.top;
  foot = () => this.tops()[this.keys.length]! - this.height;
}

const real = (key: string) => 40 + ((Number(key.slice(1)) * 37) % 200);

test("only the rows near the view are drawn", () => {
  const tops = offsets(keysOf(0, 1000), new Map(), 16);
  const { start, end } = range(tops, 30_000, 600);
  assert.ok(end - start < 60, `${end - start} rows`);
  assert.ok(tops[start]! <= 30_000 - 600 && tops[end]! >= 30_600 + 600);
});

test("the row being read stays put when older pages load above it", () => {
  const s = new Scroller(keysOf(500, 600), real);
  s.top = 2000;
  s.draw();
  const anchor = anchorOf(s.keys, s.tops(), s.top)!;
  const before = s.at(anchor.key);
  // A page of 40 rows comes above, unmeasured, then is drawn and measured as it scrolls near.
  s.keys = [...keysOf(460, 500), ...s.keys];
  s.top = restore(s.keys, s.tops(), anchor)!;
  s.draw();
  assert.equal(s.at(anchor.key), before);
  // Scrolled up into the new page, the rows measured there move nothing below.
  s.top -= 1500;
  s.draw();
  const read = anchorOf(s.keys, s.tops(), s.top)!;
  const there = s.at(read.key);
  s.keys = [...keysOf(420, 460), ...s.keys];
  s.top = restore(s.keys, s.tops(), read)!;
  s.draw();
  assert.equal(s.at(read.key), there);
});

test("a row that grows above the view leaves the view where it was", () => {
  const s = new Scroller(keysOf(0, 200), real);
  s.top = 3000;
  s.draw();
  const anchor = anchorOf(s.keys, s.tops(), s.top)!;
  const at = s.at(anchor.key);
  const grown = s.keys[s.keys.indexOf(anchor.key) - 2]!;
  s.heights.set(grown, s.heights.get(grown)! + 300);
  s.top = restore(s.keys, s.tops(), anchor)!;
  assert.equal(s.at(anchor.key), at);
});

test("jump to latest lands on the last row, drawn and measured", () => {
  const s = new Scroller(keysOf(0, 2000), real);
  s.top = 0;
  s.draw();
  // Following: each layout goes to the foot again until the heights settle.
  for (let i = 0; i < 5; i++) {
    s.top = s.foot();
    s.draw();
  }
  s.top = s.foot();
  const { end } = range(s.tops(), s.top, s.height);
  assert.equal(end, s.keys.length);
  assert.equal(s.heights.get("r1999"), real("r1999"));
  assert.equal(s.at("r1999") + real("r1999"), s.height, "the last row's foot is the view's");
});

test("an unmeasured row counts as a guess", () => {
  assert.deepEqual(offsets(["a", "b"], new Map([["a", 10]]), 4), [0, 14, 14 + GUESS]);
});

test("an unmeasured row is guessed as tall as the measured rows of its kind", () => {
  assert.equal(kindOf("fold:l:p1:34:0"), "fold");
  assert.equal(kindOf("agents:l:p1:237:0"), "agents");
  assert.equal(kindOf("l:p1:31:0:s"), "l:s");
  assert.equal(kindOf("card-42"), "card");
  const heights = new Map([
    ["fold:l:p1:1:0", 24],
    ["fold:l:p1:2:0", 28],
    ["agents:l:p1:3:0", 120],
  ]);
  const guess = guesser(heights);
  assert.equal(guess("fold:l:p1:9:0"), 26);
  assert.equal(guess("agents:l:p1:8:0"), 120);
  assert.equal(guess("l:p1:7:0:s"), GUESS);
  assert.deepEqual(offsets(["fold:l:p1:1:0", "agents:l:p1:8:0", "fold:l:p1:9:0"], heights, 0), [0, 24, 144, 170]);
});

test("find counts every match and says which message each is in", () => {
  const messages: ChatMessage[] = [
    { id: "1", seq: 1, kind: "user", text: "Fix the limit, the LIMIT", at: 1 },
    { id: "2", seq: 2, kind: "tool", text: "Read", detail: "limit.ts", at: 2 },
    { id: "3", seq: 3, kind: "thinking", text: "No match here\nlimit below the first line", at: 3 },
  ];
  const hits = findInMessages(messages, "limit");
  assert.deepEqual(hits, [
    { id: "1", count: 2 },
    { id: "2", count: 1 },
  ]);
  assert.equal(countOf(hits), 3);
  assert.deepEqual(hitOf(hits, 1), { hit: hits[0], nth: 1 });
  assert.deepEqual(hitOf(hits, 2), { hit: hits[1], nth: 0 });
  assert.equal(hitOf(hits, 3), null);
});
