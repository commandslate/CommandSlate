import assert from "node:assert/strict";
import { test } from "node:test";

import { readUsage, totalTokens } from "./usage.ts";

test("an ACP turn's usage reads in the spec's camelCase names (Grok, Google Antigravity)", () => {
  const usage = readUsage({ inputTokens: 1200, outputTokens: 300, thoughtTokens: 80, cachedReadTokens: 900, cachedWriteTokens: 40, totalTokens: 2520 });
  assert.equal(usage?.input, 1200);
  assert.equal(usage?.output, 300);
  assert.equal(usage?.reasoning, 80);
  assert.equal(usage?.cacheRead, 900);
  assert.equal(usage?.cacheWrite, 40);
  assert.equal(usage && totalTokens(usage), 2520);
});

test("a figure left out is not reported, never a zero", () => {
  const usage = readUsage({ inputTokens: 10 });
  assert.equal(usage?.output, undefined);
  assert.equal(usage?.reasoning, undefined);
  assert.equal(readUsage({}), undefined);
});
