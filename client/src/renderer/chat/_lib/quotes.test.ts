// Run with `npm test` (node --test): quotes written into a message's text and read back out of it.
import assert from "node:assert/strict";
import { test } from "node:test";

import { parseTurn } from "./attachments.ts";
import { MAX_QUOTE_CHARS, parseQuoted, pathWithLines, quotedText, withQuotes, type Quote } from "./quotes.ts";

const reply: Quote = { source: { kind: "reply" }, text: "We could cache the token in memory.\n\nIt is read on every request.", comment: "On disk, not in memory." };
const file: Quote = { source: { kind: "file", path: "src/auth/session.ts", repo: "acme-web", from: 12, to: 14 }, text: "export async function refresh() {\n  return read();\n}", comment: "" };
const diff: Quote = { source: { kind: "diff", path: "src/token.ts", repo: "acme-web", from: 3, to: 4 }, text: "-const a = 1;\n+const a = 2;\n ", comment: "Why 2?" };

test("a message is sent as its words, then each quote under where it is from, with its comment", () => {
  assert.equal(
    withQuotes("Fix both of these.", [reply, file]),
    [
      "Fix both of these.",
      "",
      "> Quote from your reply:",
      "> We could cache the token in memory.",
      ">",
      "> It is read on every request.",
      "",
      "On disk, not in memory.",
      "",
      "> Quote from `src/auth/session.ts:12-14` in acme-web:",
      "> export async function refresh() {",
      ">   return read();",
      "> }",
    ].join("\n"),
  );
});

test("what is sent reads back as the same words, quotes and comments", () => {
  const quotes = [reply, file, diff];
  assert.deepEqual(parseQuoted(withQuotes("Fix both of these.", quotes)), { text: "Fix both of these.", quotes });
  // Quotes alone, with nothing typed.
  assert.deepEqual(parseQuoted(withQuotes("", quotes)), { text: "", quotes });
  assert.deepEqual(parseQuoted(withQuotes("  ", [reply])), { text: "", quotes: [reply] });
});

test("every kind of source reads back", () => {
  const sources: Quote["source"][] = [
    { kind: "reply" },
    { kind: "file", path: "README.md" },
    { kind: "file", path: "src/a.ts", from: 7, to: 7 },
    { kind: "file", path: "src/a.ts", repo: "my repo", from: 7, to: 9 },
    { kind: "diff", path: "src/a.ts" },
    { kind: "diff", path: "src/a.ts", repo: "acme-web", from: 1, to: 2, old: true },
    // An address keeps its port and query, which are not line numbers.
    { kind: "page", url: "http://localhost:5173/settings?tab=a#b" },
    { kind: "page", url: "http://localhost:5173" },
    // A path with a colon of its own keeps it.
    { kind: "file", path: "notes/10:30 standup.md", from: 4, to: 5 },
  ];
  for (const source of sources) {
    const quote = { source, text: "a line", comment: "" };
    assert.deepEqual(parseQuoted(withQuotes("See this.", [quote])).quotes, [quote]);
  }
  assert.equal(pathWithLines({ kind: "file", path: "src/a.ts", from: 7, to: 7 }), "src/a.ts:7");
  assert.equal(pathWithLines({ kind: "file", path: "src/a.ts", from: 7, to: 9 }), "src/a.ts:7-9");
});

test("a quoted passage keeps its own blockquotes, blank lines and indentation", () => {
  const quote: Quote = { source: { kind: "reply" }, text: "> a quote in the reply\n\n    indented\n> Quote from your reply:\n> nested", comment: "first line\n\nsecond paragraph" };
  assert.deepEqual(parseQuoted(withQuotes("Words", [quote])), { text: "Words", quotes: [quote] });
});

test("a message with no quote is all words", () => {
  for (const text of ["Plain words", "> a blockquote the operator typed\nand a line", "> Quote from your reply:", "Said > Quote from your reply:\n> not a quote", "> Quote from somewhere:\n> x"]) {
    assert.deepEqual(parseQuoted(text), { text, quotes: [] });
  }
});

test("the engine's attachment line comes off before the quotes are read", () => {
  const sent = `${withQuotes("Look", [file, reply])} — Attached file(s): /Users/sample/shot.png`;
  const turn = parseTurn(sent);
  assert.deepEqual(turn.files, ["/Users/sample/shot.png"]);
  assert.deepEqual(parseQuoted(turn.text), { text: "Look", quotes: [file, reply] });
});

test("a long passage is cut on a line and says so", () => {
  const long = Array.from({ length: 400 }, (_, i) => `line ${i} of a long selection`).join("\n");
  const cut = quotedText(long);
  assert.ok(cut.length <= MAX_QUOTE_CHARS + 2);
  assert.ok(cut.endsWith("\n…"));
  assert.ok(long.startsWith(cut.slice(0, -2)));
  assert.equal(quotedText("\r\n  kept indent\r\nlast  \n\n"), "  kept indent\nlast");
});
