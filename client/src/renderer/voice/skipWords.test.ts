import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_SKIP_WORDS, stripSkipWords } from "./skipWords.ts";

test("the default fillers go, with their commas, and the sentence keeps its capital", () => {
  assert.equal(stripSkipWords("Um, so I think we should, ah, ship it.", DEFAULT_SKIP_WORDS), "So I think we should, ship it.");
});

test("a filler that ended a sentence hands its full stop back", () => {
  assert.equal(stripSkipWords("We should ship it, um. Ah, tomorrow.", DEFAULT_SKIP_WORDS), "We should ship it. Tomorrow.");
});

test("a filler that ended the take leaves no dangling comma", () => {
  assert.equal(stripSkipWords("Ship it tomorrow, um", DEFAULT_SKIP_WORDS), "Ship it tomorrow");
});

test("whole words only, case-blind", () => {
  assert.equal(stripSkipWords("UM the human ahead", DEFAULT_SKIP_WORDS), "The human ahead");
});

test("a phrase is matched as a run of words", () => {
  assert.equal(stripSkipWords("It is, you know, done. You said so.", ["you know"]), "It is, done. You said so.");
});

test("no words to skip leaves the text alone", () => {
  assert.equal(stripSkipWords("Um, hello.", []), "Um, hello.");
});
