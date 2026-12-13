import assert from "node:assert/strict";
import { test } from "node:test";

import { TextCache } from "./textCache.ts";

test("a streamed reply keeps one entry, its latest text, not one for every beginning", () => {
  const cache = new TextCache<string>(10);
  cache.set("other reply", "kept");
  let text = "";
  for (let i = 0; i < 50; i++) {
    text += `word${i} `;
    cache.set(text, `parse of ${i}`);
  }
  assert.equal(cache.count, 2);
  assert.equal(cache.get("other reply"), "kept");
  assert.equal(cache.get(text), "parse of 49");
});

test("a streamed code block, whose text always ends in a line break, keeps one entry too", () => {
  const cache = new TextCache<string>(10);
  let code = "";
  for (let i = 0; i < 30; i++) {
    code += `x${i} `;
    cache.set(`ts\n${code}\n`, `tokens of ${i}`);
  }
  assert.equal(cache.count, 1);
  assert.equal(cache.get(`ts\n${code}\n`), "tokens of 29");
});

test("the least recently read goes first once it is full", () => {
  const cache = new TextCache<number>(3);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("c", 3);
  // Read again: the newest now.
  assert.equal(cache.get("a"), 1);
  cache.set("d", 4);
  assert.equal(cache.get("b"), undefined);
  assert.deepEqual(
    ["a", "c", "d"].map((k) => cache.get(k)),
    [1, 3, 4],
  );
});

test("a text that only shares a start with an older one leaves it", () => {
  const cache = new TextCache<number>(10);
  cache.set("Done.", 1);
  cache.set("Something else", 2);
  cache.set("Done. And more", 3);
  assert.equal(cache.get("Done."), 1);
});
