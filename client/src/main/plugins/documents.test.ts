import assert from "node:assert/strict";
import { test } from "node:test";

import { stageCanvasDocument, stagedCanvasDocument, stagedPluginDocument, stagePluginDocument } from "./documents.ts";

test("a staged document is served at its address until the plugin stages another", () => {
  const first = stagePluginDocument("issues", "<p>one</p>");
  assert.match(first!, /^cs-file:\/\/plugin\/issues\/\d+\.html$/);
  const path = (url: string) => new URL(url).pathname;
  assert.equal(stagedPluginDocument(path(first!)), "<p>one</p>");
  const second = stagePluginDocument("issues", "<p>two</p>");
  assert.equal(stagedPluginDocument(path(second!)), "<p>two</p>");
  assert.equal(stagedPluginDocument(path(first!)), null);
});

test("only a plugin id and a string are staged, and only a staged path is served", () => {
  for (const id of ["", "Issues", "../x", "a/b", 7, null]) assert.equal(stagePluginDocument(id, "<p></p>"), null, String(id));
  assert.equal(stagePluginDocument("issues", 42), null);
  for (const path of ["/", "/issues", "/issues/x.html", "/../issues/1.html", "/nobody/1.html"]) assert.equal(stagedPluginDocument(path), null, path);
});

test("each canvas document is served at its own address, the oldest dropped past the cap", () => {
  const path = (url: string) => new URL(url).pathname;
  const first = stageCanvasDocument("<p>one</p>");
  assert.match(first!, /^cs-file:\/\/canvas\/\d+\.html$/);
  const second = stageCanvasDocument("<p>two</p>");
  assert.equal(stagedCanvasDocument(path(first!)), "<p>one</p>");
  assert.equal(stagedCanvasDocument(path(second!)), "<p>two</p>");
  for (let i = 0; i < 64; i++) stageCanvasDocument(`<p>${i}</p>`);
  assert.equal(stagedCanvasDocument(path(first!)), null);
  assert.equal(stageCanvasDocument(42), null);
  assert.equal(stageCanvasDocument("x".repeat(600 * 1024)), null);
  for (const p of ["/", "/x.html", "/../1.html", "/1.htm"]) assert.equal(stagedCanvasDocument(p), null, p);
});
