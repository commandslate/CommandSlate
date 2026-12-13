import assert from "node:assert/strict";
import { test } from "node:test";

import { l10n } from "../../l10n.ts";
import { detailOf, explanation, formatBytes, headline, MAX_PREVIEW_BYTES, picturesOf } from "./imageProblems.ts";

const words = l10n.chatImages;

test("sizes read in B, KB, MB and GB", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(4.2 * 1024 * 1024), "4.2 MB");
  assert.equal(formatBytes(MAX_PREVIEW_BYTES), "48 MB");
  assert.equal(formatBytes(3 * 1024 ** 4), "3072 GB");
});

test("each problem has the probe's headline and sentence", () => {
  assert.equal(headline("missing"), words.fileNotFound);
  assert.equal(headline("tooLarge"), words.tooLargeToPreview);
  assert.equal(explanation("tooLarge", 60 * 1024 * 1024), "It is 60 MB, over the 48 MB preview ceiling. Open it outside the chat instead.");
  assert.equal(explanation("denied"), words.notAllowedToRead);
});

test("an unreadable picture with no OS words is one that would not decode", () => {
  assert.equal(detailOf("unreadable"), words.couldNotDecode);
  assert.equal(detailOf("unreadable", "Input/output error"), "Input/output error");
  assert.equal(detailOf("missing"), undefined);
});

test("only files named as pictures become pictures", () => {
  assert.deepEqual(
    picturesOf(["/a/shot.PNG", "/a/notes.md", "C:\\b\\x.webp"]).map((p) => p.name),
    ["shot.PNG", "x.webp"],
  );
});
